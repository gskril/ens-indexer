# ENS Indexer

A simpler, less complete version of the [ENS Subgraph](https://thegraph.com/hosted-service/subgraph/ensdomains/ens). Built with [evm-indexer](https://github.com/gskril/evm-indexer) on [Bun](https://bun.sh).

Indexes the following contracts on Ethereum mainnet, as configured in [`src/indexer.ts`](./src/indexer.ts):

| Name                            | Contract Address                           |
| ------------------------------- | ------------------------------------------ |
| Registry                        | 0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e |
| Base Registrar                  | 0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85 |
| ETH Registrar Controller V1     | 0x283Af0B28c62C092C9727F1Ee09c02CA627EB7F5 |
| ETH Registrar Controller V2     | 0x253553366Da8546fC250F225fe3d25d0C782303b |
| ETH Registrar Controller V3     | 0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547 |
| Name Wrapper                    | 0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401 |

## Running

Requires Bun 1.4 or later and at least one **archive** RPC endpoint. Every endpoint is checked at startup, and pruned nodes are skipped.

```bash
bun install
```

```bash
RPC_URL=https://ethereum.reth.rs/rpc bun start
```

| Variable | Description |
| --- | --- |
| `RPC_URL` | Required. One or more comma-separated archive RPC URLs. Requests fail over in order. |
| `WS_URL` | Optional websocket endpoint for new heads. HTTP polling is the fallback. |
| `DATABASE_URL` | Postgres connection string. Use this in production. |
| `DATABASE_PATH` | SQLite file used when `DATABASE_URL` is unset. Default `ens.db`. |
| `DATABASE_SCHEMA` | Postgres schema for tables and views. Default `public`. |
| `PORT` | HTTP port. Default `42069`. |
| `INDEXER_VERSION` | Bump to force a rebuild when something the build id can't see changes, such as `src/utils.ts` or an ABI. |
| `STOP_BLOCK` | Stop at this block instead of following the head (benchmarks). |
| `START_BACK` | Start every contract this many blocks before the head (local testing with a non-archive RPC). Never set it in production. |

Deploys are zero-downtime on Postgres. A new build replays cached logs into its own tables, and the views switch to it only once it reaches the head. Point your platform's healthcheck at `/ready`. See the [evm-indexer README](https://github.com/gskril/evm-indexer#deploying-on-railway) for details.

## API

| Endpoint | Description |
| --- | --- |
| `GET /name/:name` | A name by its full name, e.g. `/name/nick.eth`, with its `parent` row. |
| `GET /node/:node` | A name by its namehash, with its `parent` row. |
| `GET /names` | List names. Filters: `owner` (registry or NameWrapper owner), `parent` (namehash). Sorting: `orderBy=createdAt\|expiresAt`, `order=asc\|desc`. Paging: `limit` (max 1000), `offset`. |
| `GET /health`, `/ready`, `/status` | Indexer health, readiness and sync status. |

`bigint` values are returned as strings.

Get all names owned by an address:

```
/names?owner=0x179A862703a4adfb29896552DF9e307980D19285
```

Get the most recent .eth names registered:

```
/names?parent=0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae&orderBy=createdAt&order=desc
```

Get all subnames of `ens.eth`:

```
/names?parent=0x4e34d3a81dc3a20f71bbdf2160492ddaa17ee7e5523757d47153379c13cb46df
```

For anything else, query the database directly. Each table has a view with the same name (`SELECT * FROM name`). From TypeScript, use Kysely with the schema for typed results:

```ts
import { Kysely, PostgresDialect } from 'kysely'
import { type Database, IndexerPlugin } from '@gregskril/evm-indexer/schema'
import { schema } from './src/schema'

const db = new Kysely<Database<typeof schema>>({ dialect: new PostgresDialect({ pool }), plugins: [new IndexerPlugin(schema)] })
```

## Notes to self while building

- The first record of a .eth 2LD onchain is a `Transfer` event from the Base Registrar

  - [Example from latest ETH Registrar Controller](https://etherscan.io/tx/0x4fb6fd154195a6a2e6e20104886a333cfb5d6427e29c130d500b3fbf1b3213f6#eventlog)
  - [Example from Legacy ETH Registrar Controller](https://etherscan.io/tx/0x79dd3a0474bff4c5bd977376801a0137875d86ea3c590c7a30dac3eda5c01b1a#eventlog)

- The first record of a 3LD+ onchain is a `NewOwner` event from the Registry

  - [Example](https://etherscan.io/tx/0xd37b5a426b6b50e57d7b67ac0743717a8daf482233380c51be4d7d8854b45518#eventlog)

- Trace of a .eth registration from the latest ETH Registrar ontroller:

  - user calls `controller.register`
    - controller calls `nameWrapper.registerAndWrapETH2LD`
      - wrapper calls `registrar.register`
        - registrar emits `Transfer` (from ERC721), this is the first time the name is recorded onchain
        - registrar calls `registry.setSubnodeOwner`
          - registry emits `Transfer`
          - registry emits `NewOwner`
        - registrar emits `NameRegistered`
    - controller emits `NameRegistered`

- `tokenId` from the `Transfer` event of the Base Registrar is the uint256 representation of the labelhash of the 2LD, where the parent is always `eth`

- `label` from all events is the labelhash

- `name` from the registrar controller events is the label as a string

- `name` from the Name Wrapper events is a base64 encoded string of the full name
