/**
 * Self-description for agents and other clients: the OpenAPI spec (`GET /openapi.json`) and the
 * data dictionary behind `GET /internal/schema`.
 *
 * Tables, columns, types, keys and indexes come from `schema`. Only the one-line descriptions live
 * here, and a test fails if a schema column has none, so this can't drift from the schema.
 * Nothing here is part of the build id: editing it never triggers a reindex.
 */
import type { ColumnKind } from '@gregskril/evm-indexer/schema'
import { namehash } from 'viem'

import { schema } from './schema'

type Docs = { [T in keyof typeof schema]: { description: string; columns: { [C in keyof (typeof schema)[T]['columns']]: string } } }

export const TABLE_DOCS: Docs = {
  name: {
    description: 'ENSv1 names (registry, .eth registrar and NameWrapper), one row per node. Names on ENSv2 keep a stub row here, and names registered only on ENSv2 may have none: see v2Name.',
    columns: {
      id: 'Namehash of the name (the node). Fastest way to look a name up.',
      parentId: "Namehash of the parent name. .eth 2LDs have parentId = namehash('eth').",
      labelhash: 'keccak256 of the label.',
      label: 'The label as registered (not normalized). Null when never seen in plaintext (e.g. subnames created on the registry and never wrapped) or not showable as text.',
      name: 'Full name as registered (not normalized). Null when the label was never seen in plaintext. Labels not showable as text appear as [<labelhash>].',
      owner: 'ENSv1 owner. For .eth 2LDs, whichever of the registry owner or the registrar token owner changed last. The NameWrapper contract for wrapped names; the migration graveyard for names moved to ENSv2.',
      wrappedOwner: 'NameWrapper token owner. Null if not wrapped (never wrapped, or unwrapped).',
      fuses: 'NameWrapper fuses. Null if never wrapped; kept after unwrapping. Ignore once expiresAt has passed.',
      resolver: 'ENSv1 resolver address.',
      expiresAt: 'Expiry, unix seconds. The last of the registrar or NameWrapper expiry to be written: for a .eth 2LD that was ever wrapped it may be the NameWrapper expiry (grace included). Null for subnames that were never wrapped.',
      createdAt: 'First seen, unix seconds.',
    },
  },
  v2Registry: {
    description: 'ENSv2 registry contracts and where each hangs in the registry tree.',
    columns: {
      id: 'Registry address.',
      parentRegistry: 'Address of the registry whose entry points here. The root and ETHRegistry have no rows.',
      labelId: 'labelId of the parent entry that points here.',
      node: 'Namehash of the name this registry holds children for. Null if the parent entry is unknown.',
      name: 'That name as text. Null if unknown.',
      createdAt: 'First linked, unix seconds.',
    },
  },
  v2Name: {
    description: 'ENSv2 labels, one row per (registry, labelId), kept across re-registrations. A node can have rows in more than one registry.',
    columns: {
      registry: 'Address of the registry holding the label.',
      labelId: 'Labelhash with the low 32 bits (the version) zeroed: the registry storage key.',
      labelhash: 'keccak256 of the label.',
      label: 'The label as registered (not normalized), when known.',
      node: 'Namehash of the full name. Same value as name.id in ENSv1, so join on it.',
      name: 'Full name as registered (not normalized), when known.',
      tokenId: 'Current ERC-1155 token id. Its low 32 bits change on re-registration and role changes.',
      status: "'registered', 'reserved' (held without an owner) or 'unregistered' (released).",
      owner: 'Token owner.',
      expiresAt: 'Expiry, unix seconds.',
      resolver: 'Resolver address.',
      subregistry: 'Address of the registry holding this name\'s children (see v2Registry), if any.',
      createdAt: 'First seen, unix seconds.',
      updatedAt: 'Last change, unix seconds.',
    },
  },
  v2Migration: {
    description: 'v1 .eth names moved to ENSv2 through a migration controller, one row per migration.',
    columns: {
      id: 'Event id.',
      labelhash: 'keccak256 of the label.',
      label: 'The label, when known.',
      name: 'Full name (<label>.eth), when known.',
      node: 'Namehash of the name.',
      owner: 'ENSv2 owner after the migration.',
      path: "'unlocked' (unwrapped, or wrapped without CANNOT_UNWRAP) or 'locked' (wrapped with CANNOT_UNWRAP).",
      blockNumber: 'Block of the migration.',
      timestamp: 'Block time, unix seconds.',
      txHash: 'Transaction hash.',
    },
  },
}

const SQL_TYPE: Record<ColumnKind, string> = { text: 'text', hex: 'text', bigint: 'numeric(78,0)', int: 'bigint', bool: 'boolean', json: 'jsonb' }
const TYPE_NOTE: Partial<Record<ColumnKind, string>> = { hex: 'lower-case 0x hex', bigint: 'returned as a string' }

/** Bookkeeping tables the indexer library keeps next to the data. */
const INTERNAL_TABLES: Record<string, string> = {
  _builds: 'One row per build instance: hash, lease owner, heartbeat.',
  _meta: "Key/value state. key 'live_build' is the instance the views point at; 'cursor:<instance>:<chain>' is each instance's sync cursor.",
  _logs: 'Cached raw event logs, replayed by new builds.',
  _blocks: 'Cached block headers.',
  _coverage: 'Block ranges the log cache covers.',
  _children: 'Contracts discovered through factories (ENSv2 subregistries).',
  _pending_logs: 'Logs above finality, not yet applied.',
  _undo: 'Undo records for reorgs above finality.',
  _rpc_cache: 'Cached RPC call results.',
}

export const GOTCHAS = [
  "Query the views (name, v2Name, v2Registry, v2Migration). They point at the live build. Tables named <view>__<instance> are per-build copies: the one matching liveBuild backs the views, ones in `building` are reindexes in progress (incomplete), any other is stale. A table with live: false has no view yet because no live build has it.",
  'Identifiers are camelCase, so quote them: SELECT "parentId", "expiresAt" FROM name; SELECT * FROM "v2Name".',
  "Hex values (addresses, hashes, nodes) are stored lower-case. Compare with lower('0xAbC...').",
  'bigint columns are numeric(78,0) (unix seconds for times) and come back as strings. Cast to compare with now: "expiresAt" > extract(epoch from now()).',
  `A name is on ENSv2 when it has a "v2Name" row with status = 'registered' (join node = id), or its ENSv1 owner or "wrappedOwner" is the migration graveyard '0xda021a2c1c2f99574d861ef8c6fa745851beb7f6'. Its name row is then a stub: take owner, resolver and expiry from "v2Name". Names registered only on ENSv2 may have no name row at all, so start from "v2Name" for those. GET /name and /node do this merge for you.`,
  "A .eth 2LD stays registered for a 90-day grace period after \"expiresAt\" (expiresAt + 7776000). If the name was ever wrapped (fuses not null), expiresAt may be the NameWrapper's, which already includes the grace period. Subnames with a null expiresAt don't expire.",
  'A label shown as [<64 hex chars>] in name (with label null) was registered but can\'t be shown as text (contains NUL, ".", "[" or "]", or isn\'t valid UTF-8). A null label or name means the label was never seen in plaintext.',
  "Labels and names are stored as registered, not ENSIP-15 normalized (e.g. 'Nick.eth' and 'nick.eth' are different nodes). To find a name a user typed, normalize it and look up by namehash (id / node), or use GET /name/:name.",
  `"v2Name" can hold more than one row per node (e.g. a replaced registry). Prefer status = 'registered', then the latest "updatedAt".`,
  `Useful nodes: eth = ${namehash('eth')}, root = 0x${'0'.repeat(64)}.`,
]

export type LiveState = { liveBuild: string | null; building: string[]; pgSchema: string; views: Set<string> }

/** The data dictionary served by `GET /internal/schema`. */
export function schemaDoc(live: LiveState) {
  return {
    liveBuild: live.liveBuild,
    building: live.building,
    pgSchema: live.pgSchema,
    tables: Object.entries(schema).map(([name, table]) => {
      const docs = TABLE_DOCS[name as keyof Docs]
      return {
        name,
        live: live.views.has(name),
        description: docs.description,
        primaryKey: table.primaryKey,
        indexes: table.indexes,
        columns: Object.entries(table.columns as Record<string, { kind: ColumnKind; isNotNull: boolean }>).map(([col, c]) => ({
          name: col,
          type: SQL_TYPE[c.kind],
          ...(TYPE_NOTE[c.kind] ? { note: TYPE_NOTE[c.kind] } : {}),
          nullable: !c.isNotNull,
          description: (docs.columns as Record<string, string>)[col],
        })),
      }
    }),
    internalTables: INTERNAL_TABLES,
    gotchas: GOTCHAS,
    query: 'POST /internal/sql with { "sql": "SELECT ...", "limit"?: n }. One read-only SELECT, 10s timeout, max 10000 rows.',
  }
}

// ---------------------------------------------------------------- OpenAPI

const OPENAPI_TYPE: Record<ColumnKind, object> = {
  text: { type: 'string' },
  hex: { type: 'string', pattern: '^0x[0-9a-f]*$' },
  bigint: { type: 'string', pattern: '^[0-9]+$' },
  int: { type: 'integer' },
  bool: { type: 'boolean' },
  json: {},
}

/** OpenAPI schema for a row of a table, from its definition. */
function rowSchema(name: keyof Docs) {
  const table = schema[name]
  const cols = TABLE_DOCS[name].columns as Record<string, string>
  return {
    type: 'object',
    description: TABLE_DOCS[name].description,
    required: Object.keys(table.columns),
    properties: Object.fromEntries(
      Object.entries(table.columns as Record<string, { kind: ColumnKind; isNotNull: boolean }>).map(([col, c]) => [col, { ...OPENAPI_TYPE[c.kind], ...(c.isNotNull ? {} : { nullable: true }), description: cols[col] }]),
    ),
  }
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const ok = (schema: object, description = 'OK') => ({ description, content: { 'application/json': { schema } } })
const err = (description: string) => ({ description, content: { 'application/json': { schema: ref('Error') } } })
const page = (item: object) => ok({ type: 'object', properties: { items: { type: 'array', items: item }, limit: { type: 'integer' }, offset: { type: 'integer' } } })
const q = (name: string, description: string, schema: object = { type: 'string' }) => ({ name, in: 'query', required: false, description, schema })
const p = (name: string, description: string) => ({ name, in: 'path', required: true, description, schema: { type: 'string' } })
const paging = [
  q('limit', 'Page size. Clamped to 1-1000; invalid values mean 100.', { type: 'integer', default: 100 }),
  q('offset', 'Rows to skip. Invalid values mean 0.', { type: 'integer', default: 0 }),
]
const sorting = [
  q('orderBy', 'Sort column.', { type: 'string', enum: ['createdAt', 'expiresAt'], default: 'createdAt' }),
  q('order', 'Sort direction.', { type: 'string', enum: ['asc', 'desc'], default: 'desc' }),
]
const notLive = err('The index is still syncing, or the live build doesn\'t have this table yet. See /status.')

export function openapi(serverUrl?: string) {
  const nameRow = rowSchema('name')
  return {
    openapi: '3.0.3',
    info: {
      title: 'ENS Indexer API',
      version: '1',
      description:
        'ENS names on Ethereum mainnet, ENSv1 and ENSv2, indexed with evm-indexer. bigint values are decimal strings and hex values are lower-case. ' +
        'Agents: for questions the REST endpoints don\'t cover, read GET /internal/schema first (tables, columns, gotchas), then query with POST /internal/sql. Both need an API key.',
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    tags: [{ name: 'names' }, { name: 'ensv2' }, { name: 'indexer' }, { name: 'internal', description: 'Read-only database access. Needs an API key.' }],
    paths: {
      '/name/{name}': {
        get: {
          tags: ['names'],
          summary: 'A name by its full name (ENSv1 and ENSv2)',
          description: 'The name is ENSIP-15 normalized before lookup, so Nick.eth finds nick.eth. Encoded labelhashes ([<hash>]) are allowed. Names on ENSv2 take owner, resolver and expiry from ENSv2.',
          parameters: [p('name', 'Full name, e.g. nick.eth')],
          responses: { 200: ok(ref('NameWithParent')), 400: err('The name can\'t be normalized'), 404: err('Name not found'), 503: notLive },
        },
      },
      '/node/{node}': {
        get: {
          tags: ['names'],
          summary: 'A name by its namehash',
          parameters: [p('node', 'Namehash, 0x + 64 hex chars')],
          responses: { 200: ok(ref('NameWithParent')), 400: err('Invalid node'), 404: err('Name not found'), 503: notLive },
        },
      },
      '/names': {
        get: {
          tags: ['names'],
          summary: 'List ENSv1 names, each with metadata',
          parameters: [q('owner', 'ENSv1 registry owner or NameWrapper owner (address).'), q('parent', 'Namehash of the parent: lists its direct subnames.'), ...sorting, ...paging],
          responses: { 200: page(ref('Name')), 400: err('Invalid filter'), 503: notLive },
        },
      },
      '/v2/name/{name}': {
        get: {
          tags: ['ensv2'],
          summary: 'An ENSv2 name, with the registry holding its children',
          parameters: [p('name', 'Full name, e.g. nick.eth (normalized before lookup)')],
          responses: { 200: ok(ref('V2NameWithRegistry')), 400: err('Invalid name'), 404: err('Name not found'), 503: notLive },
        },
      },
      '/v2/node/{node}': {
        get: {
          tags: ['ensv2'],
          summary: 'An ENSv2 name by its namehash',
          parameters: [p('node', 'Namehash')],
          responses: { 200: ok(ref('V2NameWithRegistry')), 400: err('Invalid node'), 404: err('Name not found'), 503: notLive },
        },
      },
      '/v2/names': {
        get: {
          tags: ['ensv2'],
          summary: 'List ENSv2 names',
          parameters: [
            q('owner', 'Token owner (address).'),
            q('registry', 'Registry address, e.g. the ETHRegistry.'),
            q('parent', 'Namehash: names in the registries that hold its children.'),
            q('status', 'Registration status.', { type: 'string', enum: ['registered', 'reserved', 'unregistered'] }),
            ...sorting,
            ...paging,
          ],
          responses: { 200: page(ref('V2Name')), 400: err('Invalid filter'), 503: notLive },
        },
      },
      '/v2/migrations': {
        get: {
          tags: ['ensv2'],
          summary: 'v1 .eth names migrated to ENSv2, newest first',
          parameters: [q('path', 'Migration path.', { type: 'string', enum: ['unlocked', 'locked'] }), ...paging],
          responses: { 200: page(ref('V2Migration')), 400: err('Invalid path'), 503: notLive },
        },
      },
      '/v2/migrations/stats': {
        get: {
          tags: ['ensv2'],
          summary: 'Migration totals, per-day counts and live v1 .eth names (cached 5 minutes)',
          responses: {
            200: ok({
              type: 'object',
              properties: {
                total: { type: 'integer' },
                unlocked: { type: 'integer' },
                locked: { type: 'integer' },
                last24h: { type: 'integer' },
                liveV1Names: { type: 'integer', description: '.eth 2LDs active or in grace on ENSv1.' },
                daily: { type: 'array', items: { type: 'object', properties: { day: { type: 'string', format: 'date' }, unlocked: { type: 'integer' }, locked: { type: 'integer' } } } },
                updatedAt: { type: 'integer', description: 'Unix seconds.' },
              },
            }),
            503: notLive,
          },
        },
      },
      '/health': {
        get: { tags: ['indexer'], summary: 'Liveness: ok, phase, build, instance, liveBuild, lastError', responses: { 200: ok({ type: 'object' }), 503: ok({ type: 'object' }, 'Indexer failed') } },
      },
      '/ready': {
        get: { tags: ['indexer'], summary: '200 once this process serves a live build, 503 before', responses: { 200: ok({ type: 'object' }), 503: ok({ type: 'object' }, 'Not ready') } },
      },
      '/status': {
        get: {
          tags: ['indexer'],
          summary: 'Sync status: build (this process), liveBuild (what the API serves), phase, and per-chain cursor, head and lag',
          responses: { 200: ok({ type: 'object' }) },
        },
      },
      '/internal/schema': {
        get: {
          tags: ['internal'],
          summary: 'Tables, columns and gotchas for POST /internal/sql. Read this before writing SQL.',
          security: [{ apiKey: [] }, { bearer: [] }],
          responses: { 200: ok(ref('SchemaDoc')), 401: err('Missing or wrong API key'), 500: err('The database could not be read') },
        },
      },
      '/internal/sql': {
        post: {
          tags: ['internal'],
          summary: 'Run one read-only SELECT',
          description: 'Runs as SELECT * FROM (<sql>) LIMIT n in a READ ONLY transaction with a 10s timeout. One statement only. See GET /internal/schema for tables and quoting rules.',
          security: [{ apiKey: [] }, { bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sql'],
                  properties: { sql: { type: 'string', example: 'SELECT name, "expiresAt" FROM name WHERE "parentId" = \'0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae\' LIMIT 5' }, limit: { type: 'integer', default: 1000, minimum: 1, maximum: 10000 } },
                },
              },
            },
          },
          responses: {
            200: ok({ type: 'object', properties: { rows: { type: 'array', items: { type: 'object' } }, rowCount: { type: 'integer' }, truncated: { type: 'boolean' }, ms: { type: 'integer' } } }),
            400: ok({ type: 'object', properties: { error: { type: 'string' }, code: { type: 'string' } } }, 'Bad request or the query failed (Postgres error message)'),
            401: err('Missing or wrong API key'),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        bearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'string' } } },
        Metadata: {
          type: 'object',
          properties: {
            version: { type: 'string', enum: ['v1', 'v2'], description: 'v2 once the name has an ENSv2 registration.' },
            status: { type: 'string', enum: ['active', 'grace', 'expired', 'reserved', 'released'], description: 'grace: a .eth 2LD in the 90 days after expiry. Unwrapped subnames are always active.' },
            wrapper: { type: 'string', enum: ['unwrapped', 'wrapped', 'emancipated', 'locked'], nullable: true, description: 'NameWrapper state. Null on ENSv2 names.' },
            registry: { type: 'string', nullable: true, description: 'ENSv2 registry holding the name. Null on ENSv1 names.' },
            normalized: { type: 'boolean', description: 'Whether name is ENSIP-15 normalized (reachable from a normalizing client).' },
          },
        },
        Name: { allOf: [nameRow, { type: 'object', properties: { metadata: ref('Metadata') } }] },
        NameWithParent: { allOf: [ref('Name'), { type: 'object', properties: { parent: { ...nameRow, nullable: true, description: 'The parent\'s ENSv1 row.' } } }] },
        V2Name: rowSchema('v2Name'),
        V2Registry: rowSchema('v2Registry'),
        V2NameWithRegistry: { allOf: [ref('V2Name'), { type: 'object', properties: { subregistryInfo: { ...rowSchema('v2Registry'), nullable: true } } }] },
        V2Migration: rowSchema('v2Migration'),
        SchemaDoc: {
          type: 'object',
          properties: {
            liveBuild: { type: 'string', nullable: true, description: 'Instance the views point at.' },
            building: { type: 'array', items: { type: 'string' }, description: 'Instances being built by a reindex (fresh heartbeat, not live). Their tables are incomplete.' },
            pgSchema: { type: 'string' },
            tables: { type: 'array', items: { type: 'object' } },
            internalTables: { type: 'object', additionalProperties: { type: 'string' } },
            gotchas: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  }
}
