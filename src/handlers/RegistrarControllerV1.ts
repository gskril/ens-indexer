import { indexer } from '../indexer'
import { getEth2LdNodeFromLabelhash, labelFields } from '../utils'

indexer.on('RegistrarControllerV1:NameRegistered', async ({ event, db }) => {
  const { name: label, label: labelhash } = event.args
  const node = getEth2LdNodeFromLabelhash(labelhash)

  // We can ignore the `owner` and `expires` fields since they are already tracked by the BaseRegistrar
  await db.update('name', { id: node }, labelFields(label, labelhash, 'eth'))
}, { prefetch: (event) => [['name', { id: getEth2LdNodeFromLabelhash(event.args.label) }]] })

// `NameRenewed` needs no handler: expiration is already tracked by the BaseRegistrar.
