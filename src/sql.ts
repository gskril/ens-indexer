import { jsonReplacer } from '@gregskril/evm-indexer/schema'
import { SQL } from 'bun'
import { timingSafeEqual } from 'node:crypto'

/**
 * `POST /internal/sql`: run one read-only query, for internal tools. Body `{ "sql": "...", "limit"?: n }`.
 *
 * Guards, in order of strength:
 * - Use a Postgres role that can only SELECT (`SQL_DATABASE_URL`). Nothing else stops a superuser from
 *   calling functions that act outside the transaction, such as `pg_terminate_backend` or `pg_read_file`.
 * - The query runs as a subquery (`SELECT * FROM (<sql>) q LIMIT $1`) with a bound parameter, so Postgres
 *   uses the extended protocol and rejects a second statement, and a data-modifying statement is a syntax error.
 * - Each query runs in a `READ ONLY` transaction that is always rolled back, with a statement timeout.
 */

const DEFAULT_LIMIT = 1000
const MAX_LIMIT = 10_000
const TIMEOUT_MS = 10_000

export type SqlOptions = { url: string; apiKey: string; schema?: string; timeoutMs?: number }

function keyMatches(given: string | null | undefined, expected: string) {
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The API key from `x-api-key` or `Authorization: Bearer <key>`. */
function requestKey(req: Request) {
  const auth = req.headers.get('authorization')
  return req.headers.get('x-api-key') ?? (auth?.startsWith('Bearer ') ? auth.slice(7) : null)
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, jsonReplacer), { status, headers: { 'content-type': 'application/json' } })

export function createSqlHandler(opts: SqlOptions) {
  // A small pool of its own, so slow ad-hoc queries can't starve the indexer's pool.
  // `prepare: false`: queries are one-off, so don't cache a named statement for each.
  const pool = new SQL({ url: opts.url, max: 2, idleTimeout: 60, prepare: false })
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS

  return async function handle(req: Request): Promise<Response> {
    if (!keyMatches(requestKey(req), opts.apiKey)) return json({ error: 'Unauthorized' }, 401)
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

    let body: { sql?: unknown; limit?: unknown }
    try {
      body = (await req.json()) as typeof body
    } catch {
      return json({ error: 'Body must be JSON: { "sql": "SELECT ...", "limit"?: number }' }, 400)
    }
    if (typeof body.sql !== 'string' || body.sql.trim() === '') return json({ error: '`sql` is required' }, 400)
    const limit = body.limit === undefined ? DEFAULT_LIMIT : Number(body.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return json({ error: `\`limit\` must be 1-${MAX_LIMIT}` }, 400)

    // Trailing semicolons would end the subquery early. The newline keeps a trailing `--` comment from eating `) q`.
    const query = body.sql.trim().replace(/;+\s*$/, '')
    const wrapped = `SELECT * FROM (\n${query}\n) AS q LIMIT $1`

    const started = performance.now()
    let conn: Awaited<ReturnType<SQL['reserve']>> | undefined
    try {
      conn = await pool.reserve()
      await conn.unsafe('BEGIN READ ONLY')
      await conn.unsafe(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`)
      if (opts.schema) await conn.unsafe(`SELECT set_config('search_path', $1, true)`, [opts.schema])
      const rows = [...(await conn.unsafe(wrapped, [limit + 1]))]
      const truncated = rows.length > limit
      if (truncated) rows.length = limit
      return json({ rows, rowCount: rows.length, truncated, ms: Math.round(performance.now() - started) })
    } catch (e: any) {
      return json({ error: e?.message ?? String(e), code: e?.errno ?? e?.code }, 400)
    } finally {
      // Session advisory locks survive ROLLBACK, and a caller could block the indexer's locks with one.
      await conn?.unsafe('ROLLBACK').catch(() => {})
      await conn?.unsafe('SELECT pg_advisory_unlock_all()').catch(() => {})
      conn?.release()
    }
  }
}
