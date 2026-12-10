import type { Db } from '@gregskril/evm-indexer'
import { type Address, type Hex, namehash, toHex } from 'viem'

import { indexer } from '../indexer'
import type { Schema } from '../schema'
import { labelFields } from '../utils'
import { childNode, ENSV2, isZeroAddress, labelIdOf, migrationPath, nextVersion, ROOT_NODE } from '../v2'

// RootRegistry, ETHRegistry and the .eth subregistries share the PermissionedRegistry events,
// so every placement gets the same handlers.
const REGISTRIES = ['V2RootRegistry', 'V2ETHRegistry', 'V2SubRegistry'] as const

const ROOT = ENSV2.rootRegistry.toLowerCase()
const ETH = ENSV2.ethRegistry.toLowerCase()
const ETH_NODE = namehash('eth')

type RegistryInfo = { node: Hex | null; name: string | null }

/** Where a registry sits in the tree. The root and ETHRegistry are fixed; others come from `SubregistryUpdated`. */
async function registryInfo(db: Db<Schema>, address: Address): Promise<RegistryInfo> {
  const a = address.toLowerCase()
  if (a === ROOT) return { node: ROOT_NODE, name: '' }
  // Fixed so .eth entries written before the current root linked it still get names.
  if (a === ETH) return { node: ETH_NODE, name: 'eth' }
  const row = await db.find('v2Registry', { id: a as Hex })
  return { node: row?.node ?? null, name: row?.name ?? null }
}

function nameFor(reg: RegistryInfo, labelhash: Hex, label: string) {
  if (reg.node === null || reg.name === null) return { node: null, name: null }
  return { node: childNode(reg.node, labelhash), name: labelFields(label, labelhash, reg.name).name }
}

const ownerOrNull = (a: Address) => (isZeroAddress(a) ? null : a)

for (const registry of REGISTRIES) {
  // A label became registered (or re-registered after expiry). Registration also resets the
  // entry's subregistry and resolver; `SubregistryUpdated`/`ResolverUpdated` follow if set.
  indexer.on(`${registry}:LabelRegistered`, async ({ event, db }) => {
    const { tokenId, labelHash, label, owner, expiry } = event.args
    const reg = await registryInfo(db, event.log.address)
    const { node, name } = nameFor(reg, labelHash, label)
    const ts = event.block.timestamp
    const values = {
      labelhash: labelHash,
      label: labelFields(label, labelHash, '').label,
      node,
      name,
      tokenId: toHex(tokenId, { size: 32 }),
      status: 'registered',
      owner: ownerOrNull(owner),
      expiresAt: expiry,
      resolver: null,
      subregistry: null,
      updatedAt: ts,
    }
    await db.upsert(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(BigInt(labelHash)), createdAt: ts, ...values },
      values,
    )

    // A v1 .eth name moving to ENSv2: the ETHRegistry registration comes from a migration controller.
    // Only the V2ETHRegistry placement: if a .eth name links the ETHRegistry as its subregistry,
    // V2SubRegistry gets the same log too. Upsert so a repeat delivery can't conflict.
    const path = registry === 'V2ETHRegistry' ? migrationPath(event.args.sender) : null
    if (path) {
      const row = {
        id: event.id,
        labelhash: labelHash,
        label: values.label,
        name,
        node,
        owner: values.owner,
        path,
        blockNumber: event.block.number,
        timestamp: ts,
        txHash: event.transaction.hash,
      }
      await db.upsert('v2Migration', row, row)
    }
  })

  // A label was reserved: held without an owner until it's registered.
  indexer.on(`${registry}:LabelReserved`, async ({ event, db }) => {
    const { tokenId, labelHash, label, expiry } = event.args
    const reg = await registryInfo(db, event.log.address)
    const { node, name } = nameFor(reg, labelHash, label)
    const ts = event.block.timestamp
    const values = {
      labelhash: labelHash,
      label: labelFields(label, labelHash, '').label,
      node,
      name,
      tokenId: toHex(tokenId, { size: 32 }),
      status: 'reserved',
      owner: null,
      expiresAt: expiry,
      resolver: null,
      subregistry: null,
      updatedAt: ts,
    }
    await db.upsert(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(BigInt(labelHash)), createdAt: ts, ...values },
      values,
    )
  })

  // Unregistering expires the label at the current block. If the label had an owner, the token is
  // burned and its version bumped, without an event carrying the new id.
  indexer.on(`${registry}:LabelUnregistered`, async ({ event, db }) => {
    const { tokenId } = event.args
    await db.update('v2Name', { registry: event.log.address, labelId: labelIdOf(tokenId) }, (row) => ({
      status: 'unregistered',
      tokenId: row.owner ? toHex(nextVersion(tokenId), { size: 32 }) : row.tokenId,
      owner: null,
      expiresAt: event.block.timestamp,
      updatedAt: event.block.timestamp,
    }))
  })

  indexer.on(`${registry}:ExpiryUpdated`, async ({ event, db }) => {
    await db.update(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(event.args.tokenId) },
      { expiresAt: event.args.newExpiry, updatedAt: event.block.timestamp },
    )
  })

  indexer.on(`${registry}:ResolverUpdated`, async ({ event, db }) => {
    await db.update(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(event.args.tokenId) },
      { resolver: ownerOrNull(event.args.resolver), updatedAt: event.block.timestamp },
    )
  })

  // Links a label to the registry that holds its children. That places the child registry in
  // the tree, so names registered in it get their full name and namehash.
  indexer.on(`${registry}:SubregistryUpdated`, async ({ event, db }) => {
    const { tokenId, subregistry } = event.args
    const key = { registry: event.log.address, labelId: labelIdOf(tokenId) }
    const entry = await db.find('v2Name', key)
    await db.update('v2Name', key, { subregistry: ownerOrNull(subregistry), updatedAt: event.block.timestamp })

    if (isZeroAddress(subregistry)) return
    const placement = { parentRegistry: event.log.address, labelId: key.labelId, node: entry?.node ?? null, name: entry?.name ?? null }
    await db.upsert('v2Registry', { id: subregistry, createdAt: event.block.timestamp, ...placement }, placement)
  })

  // Role changes burn the token and mint it again under a new id (the version in the low 32 bits).
  indexer.on(`${registry}:TokenRegenerated`, async ({ event, db }) => {
    await db.update(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(event.args.newTokenId) },
      { tokenId: toHex(event.args.newTokenId, { size: 32 }), updatedAt: event.block.timestamp },
    )
  })

  // Registries are ERC1155 tokens: transfers, mints and burns all change the owner.
  indexer.on(`${registry}:TransferSingle`, async ({ event, db }) => {
    const { to, id, value } = event.args
    if (value === 0n) return
    await db.update(
      'v2Name',
      { registry: event.log.address, labelId: labelIdOf(id) },
      { owner: ownerOrNull(to), updatedAt: event.block.timestamp },
    )
  })

  indexer.on(`${registry}:TransferBatch`, async ({ event, db }) => {
    const { to, ids, values } = event.args
    for (const [i, id] of ids.entries()) {
      if (values[i] === 0n) continue
      await db.update(
        'v2Name',
        { registry: event.log.address, labelId: labelIdOf(id) },
        { owner: ownerOrNull(to), updatedAt: event.block.timestamp },
      )
    }
  })
}
