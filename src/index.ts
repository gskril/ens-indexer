import './handlers/Registry'
import './handlers/BaseRegistrar'
import './handlers/RegistrarControllerV1'
import './handlers/RegistrarControllerV2'
import './handlers/RegistrarControllerV3'
import './handlers/NameWrapper'
import './handlers/v2Registry'

import { createApi } from './api'
import { indexer } from './indexer'
import { createSqlHandler } from './sql'

const api = createApi(() => indexer.db)

// Internal read-only SQL, enabled by SQL_API_KEY on Postgres. It answers while syncing too,
// so build tables can be inspected before the first go-live.
const sqlUrl = process.env.SQL_DATABASE_URL || process.env.DATABASE_URL
const sql =
  process.env.SQL_API_KEY && sqlUrl && /^postgres(ql)?:\/\//.test(sqlUrl)
    ? createSqlHandler({ url: sqlUrl, apiKey: process.env.SQL_API_KEY, schema: process.env.DATABASE_SCHEMA })
    : null
if (sql && !process.env.SQL_DATABASE_URL) console.warn('/internal/sql uses DATABASE_URL: set SQL_DATABASE_URL to a SELECT-only role')

// /health, /ready and /status come from the indexer; everything else goes to the API.
// Until the first sync publishes its tables there is nothing to query: say so instead of a 500.
const notLiveYet = () => {
  const { phase, chains } = indexer.status()
  const progress = Object.fromEntries(Object.entries(chains).map(([name, c]) => [name, { cursor: c.cursor }]))
  return Response.json({ error: 'The index is still syncing and not live yet. See /status for progress.', phase, chains: progress }, { status: 503, headers: { 'retry-after': '60' } })
}

indexer.serve({
  port: Number(process.env.PORT ?? 42069),
  fallback: (req) => {
    if (sql && new URL(req.url).pathname === '/internal/sql') return sql(req)
    return indexer.status().liveBuild === null ? notLiveYet() : api.fetch(req)
  },
})

process.on('SIGTERM', () => void indexer.close().then(() => process.exit(0)))
process.on('SIGINT', () => void indexer.close().then(() => process.exit(0)))

// Exit non-zero on a fatal error (bad RPC config, every RPC down, a reorg deeper than finality)
// so the platform restarts the process.
const die = (e: Error) => {
  console.error(`indexer failed: ${e.message}`)
  process.exit(1)
}
// `done` resolves after close(), or when a newer deploy of the same build took over the tables:
// exit 0 so Railway's on-failure restart doesn't bring this process back.
indexer.done.then(() => process.exit(0), die)
await indexer.start().catch(die)
