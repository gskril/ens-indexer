import { type Database, jsonReplacer } from '@gregskril/evm-indexer/schema'
import { Hono } from 'hono'
import type { Kysely } from 'kysely'
import { isAddress, isHex, namehash, zeroHash, type Hex } from 'viem'

import type { Schema } from './schema'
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, jsonReplacer), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const isNode = (v: string): v is Hex => isHex(v) && v.length === 66

/**
 * REST API over the indexed views. Takes a Kysely instance so it can run in
 * the indexer process (`indexer.db`) or in a separate one (`createReader`).
 */
export function createApi(getDb: () => Db) {
  const app = new Hono()

  async function withParent(row: NameRow | undefined) {
    if (!row) return json({ error: 'Name not found' }, 404)
    const parent = row.parentId
      ? await getDb().selectFrom('name').selectAll().where('id', '=', row.parentId).executeTakeFirst()
      : undefined
    return json({ ...row, parent: parent ?? null })
  }

  // A single name by its normalized name, e.g. /name/nick.eth
  app.get('/name/:name', async (c) => {
    const row = await getDb().selectFrom('name').selectAll().where('name', '=', c.req.param('name')).executeTakeFirst()
    return withParent(row)
  })

  // A single name by its namehash
  app.get('/node/:node', async (c) => {
    const node = c.req.param('node').toLowerCase()
    if (!isNode(node)) return json({ error: 'Invalid node' }, 400)
    const row = await getDb().selectFrom('name').selectAll().where('id', '=', node).executeTakeFirst()
    return withParent(row)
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

    const items = await query.orderBy(orderBy, order).orderBy('id').limit(limit).offset(offset).execute()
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
    return v2WithRegistry(await v2Rank(getDb()).where('name', '=', c.req.param('name')).executeTakeFirst())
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

  app.onError((err) => {
    // Before the first build reaches the head there are no views to read yet.
    console.error(`api error: ${err.message}`)
    return json({ error: 'Internal error' }, 500)
  })

  return app
}
