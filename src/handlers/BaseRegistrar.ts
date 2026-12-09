import { toHex } from 'viem'

import { indexer } from '../indexer'
import { getEth2LdNodeFromLabelhash } from '../utils'

// This is the first record of a .eth 2LD onchain
indexer.on('BaseRegistrar:Transfer', async ({ event, db }) => {
  const { to, tokenId } = event.args

  const labelhash = toHex(tokenId, { size: 32 })
  const node = getEth2LdNodeFromLabelhash(labelhash)

  await db.upsert(
    'name',
    { id: node, labelhash, owner: to, createdAt: event.block.timestamp },
    { owner: to },
  )
})

// `NameRegistered` is always emitted after `Transfer`
indexer.on('BaseRegistrar:NameRegistered', async ({ event, db }) => {
  const { id: tokenId, expires } = event.args

  const labelhash = toHex(tokenId, { size: 32 })
  const node = getEth2LdNodeFromLabelhash(labelhash)

  // We don't need to update `owner` here because it's already handled in `Transfer`
  await db.update('name', { id: node }, { expiresAt: expires })
})

indexer.on('BaseRegistrar:NameRenewed', async ({ event, db }) => {
  const { id: tokenId, expires } = event.args

  const labelhash = toHex(tokenId, { size: 32 })
  const node = getEth2LdNodeFromLabelhash(labelhash)

  await db.update('name', { id: node }, { expiresAt: expires })
})
