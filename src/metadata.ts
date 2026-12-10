import type { Database } from '@gregskril/evm-indexer/schema'
import { namehash, type Hex } from 'viem'

import type { Schema } from './schema'
import { isNormalized } from './utils'

type NameRow = Database<Schema>['name']
type V2NameRow = Database<Schema>['v2Name']

const ETH_NODE = namehash('eth')
/** Where ENSv2 migration sends ENSv1 tokens, and the ENSv1 owner of .eth names registered in ENSv2. */
const MIGRATION_GRAVEYARD = '0xda021a2c1c2f99574d861ef8c6fa745851beb7f6'
const GRACE_PERIOD = 90n * 24n * 60n * 60n

// NameWrapper fuses: https://docs.ens.domains/wrapper/fuses
const CANNOT_UNWRAP = 1
const PARENT_CANNOT_CONTROL = 1 << 16

export type NameMetadata = {
  /** Which ENS deployment the name is read from now: `v2` once it has an ENSv2 registration, `v1` otherwise. */
  version: 'v1' | 'v2'
  /**
   * `active`, `grace` (a .eth 2LD in the 90 days after expiry), `expired`, `reserved` (held without an
   * owner in ENSv2) or `released` (unregistered in ENSv2). Subnames that aren't wrapped have no expiry
   * of their own and are always `active`. A .eth 2LD that was ever wrapped never shows `grace`: its
   * stored expiry may be the NameWrapper's, which includes the grace period.
   */
  status: 'active' | 'grace' | 'expired' | 'reserved' | 'released'
  /** ENSv1 NameWrapper state. Null on ENSv2 names. */
  wrapper: 'unwrapped' | 'wrapped' | 'emancipated' | 'locked' | null
  /** ENSv2 registry holding the name. Null on ENSv1 names. */
  registry: Hex | null
  /**
   * Whether `name` is ENSIP-15 normalized. False for names that a normalizing client can't reach,
   * such as ones registered with uppercase or disallowed characters, or with a label shown as `[<hash>]`.
   */
  normalized: boolean
}

/**
 * The ENSv2 row that decides a name, from the rows sharing its node. A registered row wins, then the
 * most recently updated.
 */
export function pickV2(rows: V2NameRow[], v1: NameRow | undefined): V2NameRow | undefined {
  const ranked = [...rows].sort(
    (a, b) => Number(b.status === 'registered') - Number(a.status === 'registered') || Number(b.updatedAt - a.updatedAt),
  )
  const best = ranked[0]
  if (!best || !v1 || best.status === 'registered') return best
  // An ETHRegistry reservation (or one that was later unregistered) of a name still on ENSv1 doesn't
  // move it. A migrated name's ENSv1 token sits with the migration graveyard, so ENSv2 keeps it.
  const migrated = v1.owner === MIGRATION_GRAVEYARD || v1.wrappedOwner === MIGRATION_GRAVEYARD
  return migrated && best.status === 'unregistered' ? best : undefined
}

const nullAddress = (a: Hex | null) => (a && /^0x0{40}$/i.test(a) ? null : a)

function v1Status(row: NameRow, now: bigint): NameMetadata['status'] {
  if (row.expiresAt === null || now <= row.expiresAt) return 'active'
  if (row.parentId === ETH_NODE) {
    // A .eth 2LD that was ever wrapped may store the NameWrapper's expiry, which already includes
    // the grace period, so don't add it again.
    if (row.fuses !== null) return 'expired'
    return now <= row.expiresAt + GRACE_PERIOD ? 'grace' : 'expired'
  }
  // A subname's expiry only takes its owner away while it's wrapped and emancipated; otherwise the
  // parent stays in control and the name keeps working.
  return nullAddress(row.wrappedOwner) && (row.fuses ?? 0) & PARENT_CANNOT_CONTROL ? 'expired' : 'active'
}

function wrapperState(row: NameRow, now: bigint): NameMetadata['wrapper'] {
  if (!nullAddress(row.wrappedOwner)) return 'unwrapped'
  // Fuses stop applying once the wrapper expiry passes.
  const fuses = row.expiresAt !== null && now > row.expiresAt ? 0 : (row.fuses ?? 0)
  if (fuses & CANNOT_UNWRAP) return 'locked'
  if (fuses & PARENT_CANNOT_CONTROL) return 'emancipated'
  return 'wrapped'
}

export function nameMetadata(v1: NameRow | undefined, v2: V2NameRow | undefined, now: bigint): Omit<NameMetadata, 'normalized'> {
  if (v2) {
    const status =
      v2.status === 'unregistered' ? 'released'
      : v2.expiresAt !== null && now > v2.expiresAt ? 'expired'
      : v2.status === 'reserved' ? 'reserved'
      : 'active'
    return {
      version: 'v2',
      status,
      wrapper: null,
      registry: v2.registry,
    }
  }
  if (!v1) throw new Error('nameMetadata needs a v1 or v2 row')
  return {
    version: 'v1',
    status: v1Status(v1, now),
    wrapper: wrapperState(v1, now),
    registry: null,
  }
}

/**
 * A name's row as the API returns it. Once a name is on ENSv2, its ENSv1 row is a stub (the token
 * sits with the migration graveyard), so owner, resolver and expiry come from the ENSv2 entry, and
 * ENSv1 fields it never filled in (name, label, parent) are taken from ENSv2 too.
 */
export function nameRow(v1: NameRow | undefined, v2: V2NameRow | undefined, v2Parent: Hex | null, now: bigint) {
  const name = v1?.name ?? v2?.name ?? null
  const metadata = { ...nameMetadata(v1, v2, now), normalized: isNormalized(name) }
  if (!v2) return { ...v1!, metadata }
  return {
    id: v2.node!,
    parentId: v1?.parentId ?? v2Parent,
    labelhash: v1?.labelhash ?? v2.labelhash,
    label: v1?.label ?? v2.label,
    name,
    owner: v2.owner,
    wrappedOwner: v1?.wrappedOwner ?? null,
    fuses: v1?.fuses ?? null,
    resolver: v2.resolver,
    expiresAt: v2.expiresAt,
    createdAt: v1?.createdAt ?? v2.createdAt,
    metadata,
  }
}

export const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000))
