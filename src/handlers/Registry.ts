import { indexer } from '../indexer'
import { getNodeFromParentNodeAndLabelhash } from '../utils'

// Logged when the owner of a node assigns a new owner to a subnode.
// This is the first record of a 3LD+ onchain.
indexer.on('Registry:NewOwner', async ({ event, db }) => {
  const { node: parentNode, label: labelhash, owner } = event.args

  const node = getNodeFromParentNodeAndLabelhash(parentNode, labelhash)

  await db.upsert(
    'name',
    {
      id: node,
      parentId: parentNode,
      labelhash,
      owner,
      createdAt: event.block.timestamp,
    },
    { parentId: parentNode, labelhash, owner },
  )
}, { prefetch: (event) => [['name', { id: getNodeFromParentNodeAndLabelhash(event.args.node, event.args.label) }]] })

// Logged when the resolver for a node changes.
indexer.on('Registry:NewResolver', async ({ event, db }) => {
  const { node, resolver } = event.args

  await db.update('name', { id: node }, { resolver })
}, { prefetch: (event) => [['name', { id: event.args.node }]] })

// Logged when the owner of a node transfers ownership to a new account.
indexer.on('Registry:Transfer', async ({ event, db }) => {
  const { node, owner } = event.args

  await db.upsert(
    'name',
    { id: node, owner, createdAt: event.block.timestamp },
    { owner },
  )
}, { prefetch: (event) => [['name', { id: event.args.node }]] })
