import type { Database } from '@gregskril/evm-indexer/schema'
import { namehash, type Hex } from 'viem'

import type { Schema } from './schema'

type NameRow = Database<Schema>['name']
type V2NameRow = Database<Schema>['v2Name']

const ETH_NODE = namehash('eth')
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
   * of their own and are always `active`. A wrapped .eth 2LD's stored expiry can include the grace
   * period (the NameWrapper adds it), so it may show `active` during grace.
   */
  status: 'active' | 'grace' | 'expired' | 'reserved' | 'released'
  /** ENSv1 NameWrapper state. Null on ENSv2 names. */
  wrapper: 'unwrapped' | 'wrapped' | 'emancipated' | 'locked' | null
  /** ENSv2 registry holding the name. Null on ENSv1 names. */
  registry: Hex | null
}

/**
 * The ENSv2 row that decides a name, from the rows sharing its node. A registered row wins, then the
 * most recently updated. ETHRegistry reserves labels that are still on ENSv1, so a reservation only
 * decides a name that has no ENSv1 row.
 */
export function pickV2(rows: V2NameRow[], hasV1: boolean): V2NameRow | undefined {
  const ranked = [...rows].sort(
    (a, b) => Number(b.status === 'registered') - Number(a.status === 'registered') || Number(b.updatedAt - a.updatedAt),
  )
  const best = ranked[0]
  if (best?.status === 'reserved' && hasV1) return undefined
  return best
}

const nullAddress = (a: Hex | null) => (a && /^0x0{40}$/i.test(a) ? null : a)

function v1Status(row: NameRow, now: bigint): NameMetadata['status'] {
  if (row.expiresAt === null || now < row.expiresAt) return 'active'
  if (row.parentId === ETH_NODE) return now < row.expiresAt + GRACE_PERIOD ? 'grace' : 'expired'
  // A wrapped subname's expiry only takes its owner away once it's emancipated; until then the
  // parent stays in control and the name keeps working.
  return (row.fuses ?? 0) & PARENT_CANNOT_CONTROL ? 'expired' : 'active'
}

function wrapperState(row: NameRow, now: bigint): NameMetadata['wrapper'] {
  if (!nullAddress(row.wrappedOwner)) return 'unwrapped'
  // Fuses stop applying once the wrapper expiry passes.
  const fuses = row.expiresAt !== null && now >= row.expiresAt ? 0 : (row.fuses ?? 0)
  if (fuses & CANNOT_UNWRAP) return 'locked'
  if (fuses & PARENT_CANNOT_CONTROL) return 'emancipated'
  return 'wrapped'
}

export function nameMetadata(v1: NameRow | undefined, v2: V2NameRow | undefined, now: bigint): NameMetadata {
  if (v2) {
    const status =
      v2.status === 'unregistered' ? 'released'
      : v2.expiresAt !== null && now >= v2.expiresAt ? 'expired'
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
  const metadata = nameMetadata(v1, v2, now)
  if (!v2) return { ...v1!, metadata }
  return {
    id: v2.node!,
    parentId: v1?.parentId ?? v2Parent,
    labelhash: v1?.labelhash ?? v2.labelhash,
    label: v1?.label ?? v2.label,
    name: v1?.name ?? v2.name,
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
