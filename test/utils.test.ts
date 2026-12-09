import { describe, expect, test } from 'bun:test'
import { labelhash, namehash, packetToBytes } from 'viem/ens'

import { bytesToPacket, getEth2LdNodeFromLabelhash, getNodeFromParentNodeAndLabelhash } from '../src/utils'

describe('node helpers', () => {
  test('subnode of a parent matches namehash', () => {
    expect(getNodeFromParentNodeAndLabelhash(namehash('nick.eth'), labelhash('sub'))).toBe(namehash('sub.nick.eth'))
  })

  test('.eth 2LD node matches namehash', () => {
    expect(getEth2LdNodeFromLabelhash(labelhash('vitalik'))).toBe(namehash('vitalik.eth'))
  })
})

describe('bytesToPacket', () => {
  test('decodes DNS-encoded names', () => {
    for (const name of ['eth', 'nick.eth', 'a.b.c.eth']) {
      expect(bytesToPacket(packetToBytes(name))).toBe(name)
    }
  })
})
