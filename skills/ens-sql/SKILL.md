---
name: ens-sql
description: Answer analytics questions about ENS names on Ethereum mainnet (ENSv2 migrations, .eth registrations, expiries, owners, wrapped names, subnames, ENSv2 registries) by writing read-only SQL against Greg's ENS indexer (gskril/ens-indexer) internal endpoint. Use when someone asks for ENS counts, trends, top-N lists, per-day series, or a lookup its public endpoints don't cover. Needs ENS_SQL_API_KEY.
---

# Greg's ENS indexer SQL

Greg's ENS indexer (github.com/gskril/ens-indexer) indexes ENSv1 and ENSv2 on Ethereum mainnet into Postgres. It isn't the ENS subgraph, ENSNode, or another ENS indexer: their schemas and endpoints differ, so don't mix in queries or docs written for them. It exposes one read-only SQL endpoint for internal analytics. Use it to turn a plain-language question into a query, run it, and report the answer with the SQL you used.

## Setup

You need an API key. Ask the person for it if it isn't set, and never print the key or commit it.

| Variable | What it is |
| --- | --- |
| `ENS_SQL_API_KEY` | Required. Your team's API key. Send it as `x-api-key: <key>` or `Authorization: Bearer <key>`. |
| `ENS_INDEXER_URL` | Optional. Base URL of Greg's ENS indexer, no trailing slash. Defaults to the production deployment, `https://ens-indexer-production.up.railway.app`. Override it only to point at another deployment. |

Set the default, then check that both work before writing queries:

```bash
export ENS_INDEXER_URL="${ENS_INDEXER_URL:-https://ens-indexer-production.up.railway.app}"
curl -s "$ENS_INDEXER_URL/status" | head -c 400          # public: sync status and lag
curl -s -H "x-api-key: $ENS_SQL_API_KEY" "$ENS_INDEXER_URL/internal/schema" | head -c 400
```

A 401 means the key is wrong or was revoked. A 404 on `/internal/*` means SQL isn't enabled on that deployment.

## Workflow

1. **Read the schema first, every session.** `GET /internal/schema` returns every table, column, type and description, plus a `gotchas` list. It is generated from the code, so it is newer than this file. Where the two disagree, the schema endpoint wins.
2. **Check the question against the limits below.** If the data isn't indexed, say so plainly. Don't answer with a proxy unless you name it as one.
3. **Write one `SELECT`** (or `WITH ... SELECT`). Start with a small `limit` or a `count(*)`, then widen.
4. **Run it:**

   ```bash
   curl -s -X POST "$ENS_INDEXER_URL/internal/sql" \
     -H "x-api-key: $ENS_SQL_API_KEY" -H 'content-type: application/json' \
     -d '{"sql": "SELECT count(*) AS n FROM \"v2Migration\"", "limit": 100}'
   ```

   Building the JSON body by hand gets painful with quoted identifiers. Use `jq -n --arg sql "$SQL" '{sql: $sql, limit: 1000}'`, or a short script, to encode it.

5. **Read the response:** `{ rows, rowCount, truncated, ms }`. If `truncated` is true there were more rows than `limit`: aggregate in SQL instead of raising the limit. An error comes back as HTTP 400 with `{ error, code }`, where `error` is the Postgres message.
6. **Report** the answer, the time it was true as of (the indexer can lag; see `/status`), the SQL, and any caveat from the limits below.

## Endpoint rules

- Exactly one statement. It runs as `SELECT * FROM (<your sql>) q LIMIT n`, so no `;`-separated statements, no `EXPLAIN`, `SHOW`, bare `VALUES` or `TABLE`, and no writes.
- Read-only transaction, **10 second timeout**, 2 connections shared by everyone. Prefer indexed filters (below), and aggregate in the database rather than pulling raw rows.
- `limit` defaults to 1000, max 10000.
- Duplicate column names collapse to the last one, so alias every expression (`count(*) AS n`).
- It's shared production infrastructure. Don't loop hundreds of queries; one good aggregate beats many small ones.

## Data model

Query the views. Ignore tables named `<view>__<instance>` and tables starting with `_` unless you're debugging the indexer.

| View | One row per | Use for |
| --- | --- | --- |
| `name` | ENSv1 node (any depth) | ENSv1 names, .eth registrations before ENSv2, wrapped names, subnames |
| `"v2Name"` | (ENSv2 registry, label) | ENSv2 names: status, owner, expiry, new ENSv2 registrations |
| `"v2Migration"` | migration event | v1 .eth names moved to ENSv2, by path and time |
| `"v2Registry"` | ENSv2 registry contract | where a registry hangs in the tree |

Key facts (the schema's `gotchas` has the full list):

- **Quote camelCase identifiers**: `"v2Name"`, `"expiresAt"`, `"parentId"`, `"createdAt"`. Unquoted, Postgres lowercases them and the query fails.
- **Times are unix seconds**, stored as `numeric(78,0)` and returned as strings. Convert with `to_timestamp("createdAt")`, bucket with `date_trunc('day', to_timestamp("timestamp"))`, and compare with `extract(epoch from now())`.
- **Hex is lower-case.** Compare addresses with `lower('0xAbC...')`.
- **Names are stored as registered, not normalized.** To look up a name someone typed, prefer the public `GET /name/<name>` endpoint, or match on `name` knowing `Nick.eth` and `nick.eth` are different rows.
- **Join ENSv1 and ENSv2 on the node**: `name.id = "v2Name".node`.
- **A name on ENSv2** has a `"v2Name"` row with `status = 'registered'`. Its `name` row is a stub owned by the migration graveyard `0xda021a2c1c2f99574d861ef8c6fa745851beb7f6`, so take owner, resolver and expiry from `"v2Name"`.
- **.eth 2LDs** have `"parentId" = '0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae'` (namehash of `eth`). They stay registered for 90 days of grace after `"expiresAt"` (+ 7776000 seconds).
- **The ENSv2 ETH Registry** is `0xf60aba43e1f7f3dab1186ff03b561401c9df85e2`. Every live v1 .eth name that hasn't migrated sits there as a `'reserved'` row.
- ENSv2 went live on mainnet in **October 2026**.

Indexed columns (fast filters): `name`: `id`, `name`, `owner`, `"wrappedOwner"`, `("parentId", "createdAt")`. `"v2Name"`: `(registry, "labelId")`, `node`, `name`, `owner`, `(registry, "createdAt")`. `"v2Migration"`: `id`, `timestamp`, `node`. `"v2Registry"`: `id`, `node`.

## What the data can't answer

Say so when a question needs any of these. Don't estimate silently.

- **Revenue, prices, premiums and fees.** No registration or renewal cost is indexed. Revenue needs a different source (Dune, or an indexer change that stores the controllers' `baseCost` and `premium`).
- **Renewals.** Only the current `"expiresAt"` is stored, not a history of renewals.
- **Re-registrations.** `createdAt` is when a node was *first* seen. A name that expired and was registered again keeps its original `createdAt`, so "registrations per day" from `createdAt` counts first-ever registrations only.
- **Point-in-time state.** Each row is the current state. "How many names were active on 1 June" can only be approximated from `createdAt` and the current `expiresAt`.
- **Deep ENSv2 registries.** Registries below the ones the ETH Registry links (4LDs and deeper on ENSv2) aren't indexed, about 0.2% of ENSv2 registrations at launch.
- **Resolver records** (addresses, text records, contenthash) and **primary names** aren't indexed. Only the resolver address is.

## Recipes

Adapt these rather than starting from scratch. All are tested against the schema.

**Migration totals by path**

```sql
SELECT path, count(*) AS migrations
FROM "v2Migration"
GROUP BY path
```

**Migrations per day** (UTC)

```sql
SELECT date_trunc('day', to_timestamp("timestamp"))::date AS day,
       count(*) FILTER (WHERE path = 'unlocked') AS unlocked,
       count(*) FILTER (WHERE path = 'locked') AS locked,
       count(*) AS total
FROM "v2Migration"
GROUP BY 1
ORDER BY 1
```

**Share of live v1 .eth names that have migrated.** Same definition as `GET /v2/migrations/stats`: unexpired ETH Registry reservations are the live names still on v1.

```sql
WITH m AS (SELECT count(*) AS migrated FROM "v2Migration"),
     r AS (
       SELECT count(*) AS reserved
       FROM "v2Name"
       WHERE registry = '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2'
         AND status = 'reserved'
         AND "expiresAt" >= extract(epoch from now())
     )
SELECT migrated, reserved AS still_on_v1, migrated + reserved AS live_v1_names,
       round(100.0 * migrated / nullif(migrated + reserved, 0), 2) AS pct_migrated
FROM m, r
```

**Top accounts by names migrated**

```sql
SELECT owner, count(*) AS migrated
FROM "v2Migration"
GROUP BY owner
ORDER BY migrated DESC
LIMIT 25
```

**New .eth registrations per month** (first-ever registrations of ENSv1 .eth 2LDs; see the re-registration limit above)

```sql
SELECT date_trunc('month', to_timestamp("createdAt"))::date AS month, count(*) AS new_names
FROM name
WHERE "parentId" = '0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae'
GROUP BY 1
ORDER BY 1
```

**New ENSv2 .eth registrations per day** (registered on the ETH Registry, not through migration). For a reserved name later registered fresh, `"createdAt"` is the reservation time, so this undercounts re-registrations of lapsed v1 names; use `"updatedAt"` for "last changed".

```sql
SELECT date_trunc('day', to_timestamp(n."createdAt"))::date AS day, count(*) AS registrations
FROM "v2Name" n
WHERE n.registry = '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2'
  AND n.status = 'registered'
  AND NOT EXISTS (SELECT 1 FROM "v2Migration" m WHERE m.node = n.node)
GROUP BY 1
ORDER BY 1
```

**ENSv2 names by status**

```sql
SELECT registry = '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2' AS is_eth_registry, status, count(*) AS names
FROM "v2Name"
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC
```

**Live .eth names on ENSv1 by NameWrapper state**

```sql
SELECT CASE WHEN "wrappedOwner" IS NULL THEN 'unwrapped' ELSE 'wrapped' END AS wrapper, count(*) AS names
FROM name
WHERE "parentId" = '0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae'
  AND "expiresAt" + 7776000 > extract(epoch from now())
  AND owner <> '0xda021a2c1c2f99574d861ef8c6fa745851beb7f6'
  AND coalesce("wrappedOwner", '') <> '0xda021a2c1c2f99574d861ef8c6fa745851beb7f6'
GROUP BY 1
```

**.eth names expiring in the next 30 days, on ENSv2**

```sql
SELECT name, owner, to_timestamp("expiresAt") AS expires
FROM "v2Name"
WHERE registry = '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2'
  AND status = 'registered'
  AND "expiresAt" BETWEEN extract(epoch from now()) AND extract(epoch from now()) + 30 * 86400
ORDER BY "expiresAt"
```

**Everything about one name, across v1 and v2**

```sql
SELECT n.name, n.owner AS v1_owner, n."wrappedOwner", to_timestamp(n."createdAt") AS created,
       v.status AS v2_status, v.owner AS v2_owner, to_timestamp(v."expiresAt") AS v2_expires,
       m.path AS migration_path, to_timestamp(m."timestamp") AS migrated_at
FROM name n
LEFT JOIN "v2Name" v ON v.node = n.id AND v.registry = '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2'
LEFT JOIN "v2Migration" m ON m.node = n.id
WHERE n.name = 'nick.eth'
```

## Public endpoints

These need no key and are often enough for a simple question: `GET /name/<name>`, `GET /v2/migrations/stats`, `GET /v2/migrations`, `GET /v2/names`, `GET /names`. `GET /openapi.json` describes them all.
