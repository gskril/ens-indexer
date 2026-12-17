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

And ENSv2, live on mainnet since October 2026:

| Name                            | Contract Address                           |
| ------------------------------- | ------------------------------------------ |
| Root Registry                   | 0x2553c09bE6447BeFfdB86FA622ad41fB8f77A91e |
| ETH Registry                    | 0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2 |
| .eth subregistries              | Every registry the ETH Registry links via `SubregistryUpdated` |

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
| `SQL_API_KEY` | Enables `POST /internal/sql` (see below). One key, or a comma-separated list (`key-greg,key-enslabs`) so each consumer has its own key to revoke. Every key has the same access. Unset, the endpoint doesn't exist. Postgres only. |
| `SQL_DATABASE_URL` | Connection string for `/internal/sql`. Point it at a role that can only `SELECT`. Defaults to `DATABASE_URL`. |
| `START_BACK` | Start every contract this many blocks before the head (local testing with a non-archive RPC). Never set it in production. |

Deploys are zero-downtime on Postgres. A new build replays cached logs into its own tables, and the views switch to it only once it reaches the head. Point your platform's healthcheck at `/ready`. See the [evm-indexer README](https://github.com/gskril/evm-indexer#deploying-on-railway) for details.

## API

| Endpoint | Description |
| --- | --- |
| `GET /openapi.json` | OpenAPI 3 spec for every endpoint below, including the internal ones. `GET /` links to it. Start here (agents too). |
| `GET /name/:name` | A name by its full name, e.g. `/name/nick.eth`, with its `metadata` and `parent` row. Covers ENSv1 and ENSv2. The name is normalized (ENSIP-15) before lookup, and returns 400 if it can't be. |
| `GET /node/:node` | A name by its namehash, with its `metadata` and `parent` row. |
| `GET /names` | List names, each with its `metadata`. Filters: `owner` (ENSv1 registry or NameWrapper owner), `parent` (namehash). Sorting: `orderBy=createdAt\|expiresAt`, `order=asc\|desc`. Paging: `limit` (max 1000), `offset`. |
| `GET /v2/name/:name` | An ENSv2 name, with the registry that holds its children (`subregistryInfo`). |
| `GET /v2/node/:node` | An ENSv2 name by its namehash. |
| `GET /v2/names` | List ENSv2 names. Filters: `owner`, `registry` (address), `parent` (namehash), `status` (`registered\|reserved\|unregistered`). Same sorting and paging as `/names`. |
| `GET /v2/migrations` | v1 .eth names migrated to ENSv2 (through the unlocked or locked migration controller), newest first. Filter: `path` (`unlocked\|locked`). Paging as `/names`. |
| `GET /v2/migrations/stats` | Migration totals by path, the last 24 hours, migrations per UTC day, and the number of live v1 .eth names (unexpired ENSv2 reservations plus names already migrated). Cached for 5 minutes. |
| `GET /health`, `/ready`, `/status` | Indexer health, readiness and sync status. |

`bigint` values are returned as strings.

Labels are stored as registered, like the ENS subgraph: names aren't normalized when indexed, since a name registered with, say, uppercase letters is a separate node. `metadata.normalized` says whether a name is ENSIP-15 normalized, which is what a client needs to reach it. A label that can't be shown as text (it contains NUL, `.`, `[` or `]`, or its bytes weren't valid UTF-8) has `label: null` and appears in `name` as `[<labelhash>]`.

### Internal SQL

`POST /internal/sql` runs one read-only query, for internal tools. It's enabled by `SQL_API_KEY` and takes the key (any one of the comma-separated keys) in `x-api-key` or `Authorization: Bearer`. To revoke a consumer, remove its key from the list and redeploy. Agents can use [`skills/ens-sql/SKILL.md`](./skills/ens-sql/SKILL.md).

```bash
curl -X POST $HOST/internal/sql -H "x-api-key: $SQL_API_KEY" -d '{"sql": "SELECT name FROM name ORDER BY length(name) DESC", "limit": 10}'
```

Returns `{ rows, rowCount, truncated, ms }`. `limit` defaults to 1000 (max 10000). The query runs as a subquery of `SELECT * FROM (...) LIMIT n`, so it must be a single `SELECT` (or `WITH ... SELECT`), in a `READ ONLY` transaction with a 10s statement timeout, on a pool of 2 connections. Also set `SQL_DATABASE_URL` to a `SELECT`-only role: a superuser can still call functions such as `pg_terminate_backend` in a read-only transaction.

Replace `postgres` with the role in `DATABASE_URL` and `public` with `DATABASE_SCHEMA` (run it after the first start if the indexer creates that schema):

```sql
CREATE ROLE claude_ro LOGIN PASSWORD '...';
GRANT USAGE ON SCHEMA public TO claude_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO claude_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO claude_ro;
```

`EXPLAIN`, `SHOW` and bare `VALUES`/`TABLE` aren't supported, and duplicate column names collapse to the last one.

`GET /internal/schema` (same key) describes what to query: each table with its columns, types and a one-line description, whether its view is live, the live and building instances, and gotchas (quoting camelCase identifiers, per-build tables, the ENSv2 graveyard owner, the grace period, `[labelhash]` labels, unnormalized names). The structure comes from `src/schema.ts`, and the descriptions live in `src/docs.ts`, where the type checker requires one for every column.

### Name metadata

`/name`, `/node` and `/names` attach a `metadata` object to each name:

| Field | Values |
| --- | --- |
| `version` | `v2` once the name has an ENSv2 registration (migrated, or registered after ENSv2 launched), `v1` otherwise. |
| `status` | `active`, `grace` (a .eth 2LD in the 90 days after expiry), `expired`, `reserved` (held without an owner in ENSv2) or `released` (unregistered in ENSv2). |
| `wrapper` | ENSv1 NameWrapper state: `unwrapped`, `wrapped`, `emancipated` or `locked`. `null` on ENSv2 names. |
| `registry` | The ENSv2 registry holding the name, `null` on ENSv1 names. |

For a `v2` name, `owner`, `resolver` and `expiresAt` come from ENSv2: its ENSv1 row only holds a stub owned by the migration graveyard. `/names` lists names with an ENSv1 row (every .eth name registered in ENSv2 gets one), and its `owner` filter and `orderBy` use ENSv1 values; use `/v2/names?owner=` for ENSv2 owners.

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

### ENSv2

ENSv2 replaces the single registry with a tree of registries. Each name is an ERC1155 token in its parent's registry, and it can point at a subregistry that holds its own children: root → `eth` → ETH Registry → `nick` → nick.eth's registry → `sub`. ENSv2 names use the same namehash as ENSv1, so `node` values are comparable across both.

- `v2Name` has one row per label per registry. `labelId` is the labelhash with its low 32 bits zeroed; token ids put a version there that changes on re-registration and role changes. `owner` is the token owner and isn't cleared at expiry, so compare `expiresAt` with the current time.
- `v2Registry` records where each registry sits in the tree, so names inside it get their full `name` and `node`.
- **Coverage:** the root, the ETH Registry and every registry the ETH Registry links, which means names down to 3LDs like `sub.nick.eth`. evm-indexer can't follow factories recursively, so registries deeper than that aren't indexed; at launch they held about 0.2% of ENSv2 registrations. A subregistry's events from before it was linked aren't indexed either. ENSv2's migration creates, fills and links registries in one transaction, so this only matters for registries that were filled first and linked later.
- Names that haven't been migrated still resolve through ENSv1 and are only in `name`.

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
