import { type Database, jsonReplacer } from '@gregskril/evm-indexer/schema'
import { Hono } from 'hono'
import type { Kysely } from 'kysely'
import { isAddress, isHex, namehash, zeroHash, type Hex } from 'viem'

import { nameRow, nowSeconds, pickV2 } from './metadata'
import type { Schema } from './schema'
import { normalizeName } from './utils'
import { ENSV2 } from './v2'

type Db = Kysely<Database<Schema>>
type NameRow = Database<Schema>['name']
type V2NameRow = Database<Schema>['v2Name']

const ETH_NODE = namehash('eth')

/** Registries that hold the children of `node`. The root and ETHRegistry are fixed; others are linked by `SubregistryUpdated`. */
async function registriesForNode(db: Db, node: Hex): Promise<Hex[]> {
  if (node === zeroHash) return [ENSV2.rootRegistry.toLowerCase() as Hex]
  if (node === ETH_NODE) return [ENSV2.ethRegistry.toLowerCase() as Hex]
  const rows = await db.selectFrom('v2Registry').select('id').where('node', '=', node).execute()
  return rows.map((r) => r.id)
}

const MAX_LIMIT = 1000
const STATS_TTL_MS = 5 * 60_000

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, jsonReplacer), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const isNode = (v: string): v is Hex => isHex(v) && v.length === 66

/** Postgres undefined_table (42P01; Bun's PostgresError carries the SQLSTATE in errno): a view that the live build doesn't publish. */
export const isMissingTable = (err: any) => err?.errno === '42P01'
const c503 = (error: string) => Response.json({ error }, { status: 503, headers: { 'retry-after': '60' } })

/**
 * REST API over the indexed views. Takes a Kysely instance so it can run in
 * the indexer process (`indexer.db`) or in a separate one (`createReader`).
 */
export function createApi(getDb: () => Db) {
  const app = new Hono()

  /** The parent node of each ENSv2 registry: the node it holds children for. */
  async function registryNodes(db: Db, registries: Hex[]) {
    const nodes = new Map<Hex, Hex | null>([
      [ENSV2.rootRegistry.toLowerCase() as Hex, zeroHash],
      [ENSV2.ethRegistry.toLowerCase() as Hex, ETH_NODE],
    ])
    const missing = [...new Set(registries)].filter((r) => !nodes.has(r))
    if (missing.length > 0) {
      const rows = await db.selectFrom('v2Registry').select(['id', 'node']).where('id', 'in', missing).execute()
      for (const r of rows) nodes.set(r.id, r.node)
    }
    return nodes
  }

  /** ENSv1 rows (when there are any) for these nodes, merged with their ENSv2 entries and with `metadata` attached. */
  async function withMetadata(db: Db, nodes: Hex[], v1Rows: NameRow[]) {
    const v1 = new Map(v1Rows.map((r) => [r.id, r]))
    const v2 = new Map<Hex, V2NameRow[]>()
    if (nodes.length > 0) {
      for (const r of await db.selectFrom('v2Name').selectAll().where('node', 'in', nodes).execute()) {
        v2.set(r.node!, [...(v2.get(r.node!) ?? []), r])
      }
    }
    const picked = new Map(nodes.map((n) => [n, pickV2(v2.get(n) ?? [], v1.get(n))]))
    const parents = await registryNodes(db, [...picked.values()].flatMap((r) => (r ? [r.registry] : [])))
    const now = nowSeconds()
    return nodes.flatMap((n) => {
      const row = v1.get(n)
      const entry = picked.get(n)
      if (!row && !entry) return []
      return [nameRow(row, entry, entry ? (parents.get(entry.registry) ?? null) : null, now)]
    })
  }

  /** One name by its node, from ENSv1 and ENSv2. Names registered since ENSv2 launched may only be in ENSv2. */
  async function nameResponse(node: Hex) {
    const db = getDb()
    const v1 = await db.selectFrom('name').selectAll().where('id', '=', node).execute()
    const [row] = await withMetadata(db, [node], v1)
    if (!row) return json({ error: 'Name not found' }, 404)
    const parent = row.parentId
      ? await db.selectFrom('name').selectAll().where('id', '=', row.parentId).executeTakeFirst()
      : undefined
    return json({ ...row, parent: parent ?? null })
  }

  // A single name by its full name, e.g. /name/nick.eth. The name is normalized first (ENSIP-15), so
  // /name/Nick.eth finds nick.eth. Encoded labelhashes ([<hash>]) are allowed for unknown labels.
  app.get('/name/:name', async (c) => {
    // ENSv1 rows don't always have a name (e.g. stubs left by ENSv2 registrations), so go by namehash.
    let node: Hex
    try {
      node = namehash(normalizeName(c.req.param('name')))
    } catch {
      return json({ error: 'Invalid name' }, 400)
    }
    return nameResponse(node)
  })

  // A single name by its namehash
  app.get('/node/:node', async (c) => {
    const node = c.req.param('node').toLowerCase()
    if (!isNode(node)) return json({ error: 'Invalid node' }, 400)
    return nameResponse(node)
  })

  /**
   * List names.
   *   ?owner=0x…          registry owner or NameWrapper owner
   *   ?parent=0x…         direct subnames of a node (e.g. namehash('eth'))
   *   ?orderBy=createdAt|expiresAt  &order=asc|desc  &limit=100  &offset=0
   */
  app.get('/names', async (c) => {
    const q = c.req.query()
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), MAX_LIMIT)
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0)
    const orderBy = q.orderBy === 'expiresAt' ? 'expiresAt' : 'createdAt'
    const order = q.order === 'asc' ? 'asc' : 'desc'

    let query = getDb().selectFrom('name').selectAll()

    if (q.owner !== undefined) {
      const owner = q.owner.toLowerCase()
      if (!isAddress(owner)) return json({ error: 'Invalid owner' }, 400)
      query = query.where((eb) => eb.or([eb('owner', '=', owner), eb('wrappedOwner', '=', owner)]))
    }
    if (q.parent !== undefined) {
      const parent = q.parent.toLowerCase()
      if (!isNode(parent)) return json({ error: 'Invalid parent' }, 400)
      query = query.where('parentId', '=', parent)
    }

    const rows = await query.orderBy(orderBy, order).orderBy('id').limit(limit).offset(offset).execute()
    const items = await withMetadata(getDb(), rows.map((r) => r.id), rows)
    return json({ items, limit, offset })
  })

  // ---------------------------------------------------------------- ENSv2

  // A name can have rows in more than one registry (e.g. a registry that was replaced).
  // Prefer the registered one, then the most recently updated.
  const v2Rank = (db: Db) =>
    db
      .selectFrom('v2Name')
      .selectAll()
      .orderBy((eb) => eb.case().when('status', '=', 'registered').then(0).else(1).end())
      .orderBy('updatedAt', 'desc')

  async function v2WithRegistry(row: V2NameRow | undefined) {
    if (!row) return json({ error: 'Name not found' }, 404)
    // The registry that holds this name's children, if any.
    const subregistry = row.subregistry
      ? await getDb().selectFrom('v2Registry').selectAll().where('id', '=', row.subregistry).executeTakeFirst()
      : undefined
    return json({ ...row, subregistryInfo: subregistry ?? null })
  }

  app.get('/v2/name/:name', async (c) => {
    let name: string
    try {
      name = normalizeName(c.req.param('name'))
    } catch {
      return json({ error: 'Invalid name' }, 400)
    }
    return v2WithRegistry(await v2Rank(getDb()).where('name', '=', name).executeTakeFirst())
  })

  app.get('/v2/node/:node', async (c) => {
    const node = c.req.param('node').toLowerCase()
    if (!isNode(node)) return json({ error: 'Invalid node' }, 400)
    return v2WithRegistry(await v2Rank(getDb()).where('node', '=', node).executeTakeFirst())
  })

  /**
   * List ENSv2 names.
   *   ?owner=0x…      token owner
   *   ?registry=0x…   names in a registry (e.g. the ETHRegistry)
   *   ?parent=0x…     names under a node, via the registries that hold its children
   *   ?status=registered|reserved|unregistered
   *   ?orderBy=createdAt|expiresAt  &order=asc|desc  &limit=100  &offset=0
   */
  app.get('/v2/names', async (c) => {
    const q = c.req.query()
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), MAX_LIMIT)
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0)
    const orderBy = q.orderBy === 'expiresAt' ? 'expiresAt' : 'createdAt'
    const order = q.order === 'asc' ? 'asc' : 'desc'
    const db = getDb()

    let query = db.selectFrom('v2Name').selectAll()

    if (q.owner !== undefined) {
      const owner = q.owner.toLowerCase()
      if (!isAddress(owner)) return json({ error: 'Invalid owner' }, 400)
      query = query.where('owner', '=', owner)
    }
    if (q.registry !== undefined) {
      const registry = q.registry.toLowerCase()
      if (!isAddress(registry)) return json({ error: 'Invalid registry' }, 400)
      query = query.where('registry', '=', registry)
    }
    if (q.parent !== undefined) {
      const parent = q.parent.toLowerCase()
      if (!isNode(parent)) return json({ error: 'Invalid parent' }, 400)
      const registries = await registriesForNode(db, parent)
      if (registries.length === 0) return json({ items: [], limit, offset })
      query = query.where('registry', 'in', registries)
    }
    if (q.status !== undefined) {
      if (!['registered', 'reserved', 'unregistered'].includes(q.status)) return json({ error: 'Invalid status' }, 400)
      query = query.where('status', '=', q.status)
    }

    const items = await query
      .orderBy(orderBy, order)
      .orderBy('registry')
      .orderBy('labelId')
      .limit(limit)
      .offset(offset)
      .execute()
    return json({ items, limit, offset })
  })

  /**
   * v1 .eth names migrated to ENSv2, newest first.
   *   ?path=unlocked|locked  &limit=100  &offset=0
   */
  app.get('/v2/migrations', async (c) => {
    const q = c.req.query()
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), MAX_LIMIT)
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0)
    let query = getDb().selectFrom('v2Migration').selectAll()
    if (q.path !== undefined) {
      if (q.path !== 'unlocked' && q.path !== 'locked') return json({ error: 'Invalid path' }, 400)
      query = query.where('path', '=', q.path)
    }
    const items = await query.orderBy('timestamp', 'desc').orderBy('id', 'desc').limit(limit).offset(offset).execute()
    return json({ items, limit, offset })
  })

  // Totals, migrations per UTC day, and the share of live v1 .eth names. Cached: the live-name
  // count scans every ETHRegistry reservation.
  // Concurrent requests share one in-flight computation; a failure isn't cached.
  let stats: { at: number; body: Promise<unknown> } | undefined
  app.get('/v2/migrations/stats', async () => {
    if (!stats || Date.now() - stats.at >= STATS_TTL_MS) {
      const entry = { at: Date.now(), body: migrationStats(getDb()) }
      stats = entry
      entry.body.catch(() => {
        if (stats === entry) stats = undefined
      })
    }
    return json(await stats.body)
  })

  async function migrationStats(db: Db) {
    const now = BigInt(Math.floor(Date.now() / 1000))
    const [rows, live] = await Promise.all([
      db.selectFrom('v2Migration').select(['timestamp', 'path']).execute(),
      // v1 expiries no longer say what's live: since ENSv2, v1 names that lapse go to the graveyard
      // with a max expiry. Every live v1 name is a reserved entry on the ETHRegistry instead.
      db
        .selectFrom('v2Name')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('registry', '=', ENSV2.ethRegistry.toLowerCase() as Hex)
        .where('status', '=', 'reserved')
        .where('expiresAt', '>=', now)
        .executeTakeFirstOrThrow(),
    ])
    const days = new Map<string, { unlocked: number; locked: number }>()
    let unlocked = 0
    let last24h = 0
    for (const r of rows) {
      const day = new Date(Number(r.timestamp) * 1000).toISOString().slice(0, 10)
      const d = days.get(day) ?? { unlocked: 0, locked: 0 }
      if (r.path === 'locked') d.locked++
      else (d.unlocked++, unlocked++)
      days.set(day, d)
      if (r.timestamp >= now - 86400n) last24h++
    }
    return {
      total: rows.length,
      unlocked,
      locked: rows.length - unlocked,
      last24h,
      // v1 names whose ENSv2 reservation hasn't expired, plus those already migrated. A reservation's
      // expiry runs past the v1 expiry (by 62 days in the names checked), so it covers most of grace.
      liveV1Names: Number(live.n) + rows.length,
      daily: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({ day, ...d })),
      updatedAt: Number(now),
    }
  }

  app.onError((err) => {
    // A table that the live build doesn't have yet (a reindex that adds it is still running).
    if (isMissingTable(err)) {
      console.warn(`api: missing table (503): ${err.message}`)
      return c503('This endpoint isn\'t available yet: the live build doesn\'t have its table. A newer build is indexing it; see /status.')
    }
    console.error(`api error: ${err.message}`)
    return json({ error: 'Internal error' }, 500)
  })

  return app
}
