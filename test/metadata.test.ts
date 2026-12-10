import { describe, expect, test } from 'bun:test'
import { namehash } from 'viem/ens'

import { nameMetadata, pickV2 } from '../src/metadata'

const NOW = 2_000_000_000n
const DAY = 86_400n
const eth = namehash('eth')

const v1 = (over = {}) => ({
  id: namehash('nick.eth'),
  parentId: eth,
  labelhash: null,
  label: 'nick',
  name: 'nick.eth',
  owner: '0x0000000000000000000000000000000000000001',
  wrappedOwner: null,
  fuses: null,
  resolver: null,
  expiresAt: NOW + DAY,
  createdAt: 1n,
  ...over,
}) as any

const v2 = (over = {}) => ({
  registry: '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2',
  labelId: '0x00',
  node: namehash('nick.eth'),
  status: 'registered',
  owner: '0x0000000000000000000000000000000000000002',
  expiresAt: NOW + DAY,
  resolver: null,
  subregistry: null,
  createdAt: 1n,
  updatedAt: 1n,
  ...over,
}) as any

describe('pickV2', () => {
  test('a reservation only decides a name with no ENSv1 row', () => {
    expect(pickV2([v2({ status: 'reserved' })], v1())).toBeUndefined()
    expect(pickV2([v2({ status: 'reserved' })], undefined)?.status).toBe('reserved')
  })

  test('an unregistered row only decides a migrated name', () => {
    expect(pickV2([v2({ status: 'unregistered' })], v1())).toBeUndefined()
    expect(pickV2([v2({ status: 'unregistered' })], v1({ owner: '0xda021a2c1c2f99574d861ef8c6fa745851beb7f6' }))?.status).toBe('unregistered')
  })

  test('prefers the registered row', () => {
    const rows = [v2({ status: 'unregistered', updatedAt: 9n }), v2({ status: 'registered', updatedAt: 1n })]
    expect(pickV2(rows, v1())?.status).toBe('registered')
  })
})

describe('nameMetadata', () => {
  test('ENSv2 decides once a name is registered there', () => {
    expect(nameMetadata(v1(), v2(), NOW)).toMatchObject({ version: 'v2', status: 'active', wrapper: null })
    expect(nameMetadata(v1(), v2({ status: 'unregistered' }), NOW).status).toBe('released')
  })

  test('.eth 2LD lifecycle', () => {
    expect(nameMetadata(v1({ expiresAt: NOW - DAY }), undefined, NOW).status).toBe('grace')
    expect(nameMetadata(v1({ expiresAt: NOW - 91n * DAY }), undefined, NOW).status).toBe('expired')
    // Wrapped once: the stored expiry may already include grace.
    expect(nameMetadata(v1({ expiresAt: NOW - DAY, fuses: 196608 }), undefined, NOW).status).toBe('expired')
  })

  test('a wrapped subname past its expiry only expires once emancipated', () => {
    const sub = { parentId: namehash('nick.eth'), wrappedOwner: '0x0000000000000000000000000000000000000003', expiresAt: 0n }
    expect(nameMetadata(v1({ ...sub, fuses: 0 }), undefined, NOW).status).toBe('active')
    expect(nameMetadata(v1({ ...sub, fuses: 65536 }), undefined, NOW).status).toBe('expired')
    expect(nameMetadata(v1({ ...sub, wrappedOwner: null, fuses: 65536 }), undefined, NOW).status).toBe('active')
  })

  test('wrapper state from fuses', () => {
    const wrapped = { wrappedOwner: '0x0000000000000000000000000000000000000003' }
    expect(nameMetadata(v1(), undefined, NOW).wrapper).toBe('unwrapped')
    expect(nameMetadata(v1({ ...wrapped, fuses: 0 }), undefined, NOW).wrapper).toBe('wrapped')
    expect(nameMetadata(v1({ ...wrapped, fuses: 65536 }), undefined, NOW).wrapper).toBe('emancipated')
    expect(nameMetadata(v1({ ...wrapped, fuses: 65537 }), undefined, NOW).wrapper).toBe('locked')
  })
})
