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
      // Not .short() yet: that would turn ['parentId', 'createdAt'] into one btree and drop the createdAt
      // btree that serves unfiltered /names. Add ['createdAt'] with the next schema change (it reindexes).
      parentId: t.hex(),
      labelhash: t.hex(),
      label: t.text(),
      name: t.text(),
      owner: t.hex().short(),
      wrappedOwner: t.hex().short(),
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

  // ---------------------------------------------------------------- ENSv2
  //
  // ENSv2 replaces the single registry with a tree of registries: each name's entry lives in its
  // parent's registry and can point at a subregistry that holds its children. The tree starts at
  // the RootRegistry (e.g. root -> "eth" -> ETHRegistry -> "nick" -> nick.eth's UserRegistry).

  /** A registry contract and where it hangs in the tree, from its parent's `SubregistryUpdated`. */
  v2Registry: table(
    {
      id: t.hex().primaryKey(), // registry address
      parentRegistry: t.hex(), // null for the root
      labelId: t.hex(), // the parent entry that points here
      node: t.hex().short(), // namehash of the name this registry holds children for
      name: t.text(),
      createdAt: t.bigint().notNull(),
    },
    { indexes: [['node']] },
  ),

  /** A label in a registry. One row per (registry, label), kept across re-registrations. */
  v2Name: table(
    {
      registry: t.hex().notNull(),
      // Labelhash with the 32-bit version zeroed: the registry's storage key for the label.
      // Token ids carry a version in the low 32 bits that changes on re-registration and role changes.
      labelId: t.hex().notNull(),
      labelhash: t.hex(),
      label: t.text(),
      node: t.hex().short(), // namehash(name), the same value as ENSv1's node for the name
      name: t.text(),
      tokenId: t.hex(),
      status: t.text().notNull(), // 'registered' | 'reserved' | 'unregistered'
      owner: t.hex().short(),
      expiresAt: t.bigint(),
      resolver: t.hex(),
      subregistry: t.hex(),
      createdAt: t.bigint().notNull(),
      updatedAt: t.bigint().notNull(),
    },
    {
      primaryKey: ['registry', 'labelId'],
      indexes: [['node'], ['name'], ['owner'], ['registry', 'createdAt']],
    },
  ),

  /** A v1 .eth name moved to ENSv2 through a migration controller. One row per migration. */
  v2Migration: table(
    {
      id: t.text().primaryKey(), // event id
      labelhash: t.hex().notNull(),
      label: t.text(),
      name: t.text(),
      node: t.hex().short(),
      owner: t.hex(), // owner on ENSv2 after the migration
      path: t.text().notNull(), // 'unlocked' | 'locked'
      blockNumber: t.bigint().notNull(),
      timestamp: t.bigint().notNull(),
      txHash: t.hex().notNull(),
    },
    { indexes: [['timestamp'], ['node']] },
  ),
}

export type Schema = typeof schema
