/**
 * Database schema. Plain data with no runtime dependencies besides
 * `@gregskril/evm-indexer/schema`, so other services can import it for typed
 * Kysely reads:
 *
 *   const db = new Kysely<Database<typeof schema>>({ dialect, plugins: [new IndexerPlugin(schema)] })
 */
import { t, table } from '@gregskril/evm-indexer/schema'

export const schema = {
  name: table(
    {
      id: t.hex().primaryKey(), // namehash
      parentId: t.hex(),
      labelhash: t.hex(),
      label: t.text(),
      name: t.text(),
      owner: t.hex(),
      wrappedOwner: t.hex(),
      fuses: t.int(),
      resolver: t.hex(),
      expiresAt: t.bigint(),
      createdAt: t.bigint().notNull(),
    },
    {
      indexes: [
        ['name'],
        ['owner'],
        ['wrappedOwner'],
        ['parentId', 'createdAt'],
      ],
    },
  ),
}

export type Schema = typeof schema
