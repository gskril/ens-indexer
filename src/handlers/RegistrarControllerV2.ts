import { indexer } from '../indexer'
import { getEth2LdNodeFromLabelhash, labelFields } from '../utils'

indexer.on('RegistrarControllerV2:NameRegistered', async ({ event, db }) => {
  const { name: label, label: labelhash } = event.args
  const node = getEth2LdNodeFromLabelhash(labelhash)

  // We can ignore the `owner` and `expires` fields since they are already tracked by the BaseRegistrar
  await db.update('name', { id: node }, labelFields(label, labelhash, 'eth'))
}, { prefetch: (event) => [['name', { id: getEth2LdNodeFromLabelhash(event.args.label) }]] })

// Expiration is already tracked by the BaseRegistrar, but renewals let us pick up labels
// that were originally registered privately, before the permanent registrar.
indexer.on('RegistrarControllerV2:NameRenewed', async ({ event, db }) => {
  const { name: label, label: labelhash } = event.args
  const node = getEth2LdNodeFromLabelhash(labelhash)

  await db.update('name', { id: node }, labelFields(label, labelhash, 'eth'))
}, { prefetch: (event) => [['name', { id: getEth2LdNodeFromLabelhash(event.args.label) }]] })
