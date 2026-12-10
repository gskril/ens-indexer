import { toBytes, toHex } from 'viem'

import { indexer } from '../indexer'
import { decodeDnsName, displayLabel, isValidLabel } from '../utils'

// Fires before `NameWrapped`
indexer.on('NameWrapper:TransferSingle', async ({ event, db }) => {
  const { to, id } = event.args
  const node = toHex(id, { size: 32 })

  await db.update('name', { id: node }, { wrappedOwner: to })
}, { prefetch: (event) => [['name', { id: toHex(event.args.id, { size: 32 }) }]] })

indexer.on('NameWrapper:TransferBatch', async ({ event, db }) => {
  const { to, ids } = event.args

  // Writes are buffered in memory and flushed once per chunk, so a loop is cheap.
  for (const id of ids) {
    await db.update('name', { id: toHex(id, { size: 32 }) }, { wrappedOwner: to })
  }
}, { prefetch: (event) => event.args.ids.map((id) => ['name', { id: toHex(id, { size: 32 }) }] as const) })

indexer.on('NameWrapper:NameWrapped', async ({ event, db }) => {
  const { node, name: encodedName, owner, fuses, expiry } = event.args

  const labels = decodeDnsName(toBytes(encodedName))
  const first = labels[0]

  await db.update('name', { id: node }, {
    name: labels.map((l) => displayLabel(l.label, l.labelhash)).join('.'),
    label: first && isValidLabel(first.label, first.labelhash) ? first.label : null,
    labelhash: first?.labelhash ?? null,
    owner: event.log.address,
    wrappedOwner: owner,
    fuses,
    expiresAt: expiry,
  })
}, { prefetch: (event) => [['name', { id: event.args.node }]] })

indexer.on('NameWrapper:NameUnwrapped', async ({ event, db }) => {
  const { node } = event.args

  // We can ignore `owner` because it will be taken care of by the Registry
  await db.update('name', { id: node }, { wrappedOwner: null })
}, { prefetch: (event) => [['name', { id: event.args.node }]] })

indexer.on('NameWrapper:ExpiryExtended', async ({ event, db }) => {
  const { node, expiry } = event.args

  await db.update('name', { id: node }, { expiresAt: expiry })
}, { prefetch: (event) => [['name', { id: event.args.node }]] })

indexer.on('NameWrapper:FusesSet', async ({ event, db }) => {
  const { node, fuses } = event.args

  await db.update('name', { id: node }, { fuses })
}, { prefetch: (event) => [['name', { id: event.args.node }]] })
