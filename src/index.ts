import './handlers/Registry'
import './handlers/BaseRegistrar'
import './handlers/RegistrarControllerV1'
import './handlers/RegistrarControllerV2'
import './handlers/RegistrarControllerV3'
import './handlers/NameWrapper'
import './handlers/v2Registry'

import { createApi } from './api'
import { indexer } from './indexer'

const api = createApi(() => indexer.db)

// /health, /ready and /status come from the indexer; everything else goes to the API.
indexer.serve({ port: Number(process.env.PORT ?? 42069), fallback: (req) => api.fetch(req) })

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
