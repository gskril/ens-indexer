import { type Hex, keccak256, zeroAddress, zeroHash } from 'viem'

/**
 * ENSv2 mainnet deployment, from ensdomains/contracts-v2 (`contracts/deployments/mainnet`
 * on the `deploy/mainnet-v2-20261002` branch). Verified on-chain:
 * RootRegistry.getSubregistry("eth") is the ETHRegistry, and the ENSv1 resolver for `eth`
 * is the ENSV2Resolver from the same deployment.
 *
 * Coverage: the root, the ETHRegistry and every registry the ETHRegistry links (so names up
 * to 3LDs like sub.nick.eth). evm-indexer can't follow factories recursively, so registries
 * below that are not indexed. At the time of writing they hold 0.2% of ENSv2 registrations.
 */
export const ENSV2 = {
  rootRegistry: '0x2553c09bE6447BeFfdB86FA622ad41fB8f77A91e',
  rootRegistryStartBlock: 26183742,
  ethRegistry: '0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2',
  ethRegistryStartBlock: 26105621,
  // v1 .eth names move to ENSv2 through these: the v1 token goes to the graveyard and the
  // controller registers the name on the ETHRegistry, so it is that LabelRegistered's `sender`.
  // Unlocked: unwrapped names and wrapped names without CANNOT_UNWRAP. Locked: wrapped names
  // with CANNOT_UNWRAP burned, whose fuses become ENSv2 roles.
  unlockedMigrationController: '0xab821ca676cf2e0790fa273526a165cfa86aeb64',
  lockedMigrationController: '0x3cea18620883a69ed349b23328a3b6302598e51a',
} as const

/** The migration path of an ETHRegistry registration, or null if it isn't a migration from ENSv1. */
export function migrationPath(sender: string): 'unlocked' | 'locked' | null {
  const s = sender.toLowerCase()
  if (s === ENSV2.unlockedMigrationController) return 'unlocked'
  if (s === ENSV2.lockedMigrationController) return 'locked'
  return null
}

/** The registry's storage key for a label: the labelhash, token id or resource with its 32-bit version zeroed. */
export function labelIdOf(anyId: bigint): Hex {
  const id = anyId - (anyId & 0xffffffffn)
  return `0x${id.toString(16).padStart(64, '0')}`
}

/** The token id's version: the low 32 bits. */
export const versionOf = (tokenId: bigint) => Number(tokenId & 0xffffffffn)

export const isZeroAddress = (a: string) => a.toLowerCase() === zeroAddress

export function childNode(parentNode: Hex, labelhash: Hex): Hex {
  return keccak256(`${parentNode}${labelhash.slice(2)}` as Hex)
}

export const ROOT_NODE = zeroHash

/** The token id with its version incremented (uint32, wrapping like the contract). */
export const nextVersion = (tokenId: bigint) => BigInt(labelIdOf(tokenId)) + BigInt((versionOf(tokenId) + 1) % 2 ** 32)
