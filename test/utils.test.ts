import { describe, expect, test } from 'bun:test'
import { labelhash, namehash, packetToBytes } from 'viem/ens'

import { bytesToPacket, decodeDnsName, getEth2LdNodeFromLabelhash, getNodeFromParentNodeAndLabelhash, isValidLabel, labelFields } from '../src/utils'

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

describe('invalid labels', () => {
  test('labels with NUL, dots or brackets are shown as their encoded labelhash', () => {
    for (const label of ['ni\0ck', 'a.b', '[x]']) {
      const hash = labelhash(label)
      expect(isValidLabel(label)).toBe(false)
      expect(labelFields(label, hash, 'eth')).toEqual({ label: null, name: `[${hash.slice(2)}].eth` })
    }
    expect(labelFields('nick', labelhash('nick'), 'eth')).toEqual({ label: 'nick', name: 'nick.eth' })
    expect(labelFields('eth', labelhash('eth'), '')).toEqual({ label: 'eth', name: 'eth' })
  })

  test('DNS-encoded names keep the labelhash of the raw label bytes', () => {
    // 'ni\0ck' as a label, then 'eth'
    const bytes = new Uint8Array([5, 0x6e, 0x69, 0, 0x63, 0x6b, 3, 0x65, 0x74, 0x68, 0])
    const labels = decodeDnsName(bytes)
    expect(labels.map((l) => l.labelhash)).toEqual([labelhash('ni\0ck'), labelhash('eth')])
    // The encoded name still hashes to the real node: namehash treats [hash] labels as that hash.
    expect(bytesToPacket(bytes)).toBe(`[${labelhash('ni\0ck').slice(2)}].eth`)
    expect(namehash(bytesToPacket(bytes))).toBe(getNodeFromParentNodeAndLabelhash(namehash('eth'), labelhash('ni\0ck')))
  })
})
