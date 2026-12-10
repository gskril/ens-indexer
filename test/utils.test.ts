import { describe, expect, test } from 'bun:test'
import { bytesToString, keccak256 } from 'viem'
import { labelhash, namehash, packetToBytes } from 'viem/ens'

import { bytesToPacket, decodeDnsName, getEth2LdNodeFromLabelhash, getNodeFromParentNodeAndLabelhash, isNormalized, isValidLabel, labelFields, normalizeName } from '../src/utils'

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
      expect(isValidLabel(label, hash)).toBe(false)
      expect(labelFields(label, hash, 'eth')).toEqual({ label: null, name: `[${hash.slice(2)}].eth` })
    }
    expect(labelFields('nick', labelhash('nick'), 'eth')).toEqual({ label: 'nick', name: 'nick.eth' })
    expect(labelFields('eth', labelhash('eth'), '')).toEqual({ label: 'eth', name: 'eth' })
  })

  test('labels that were invalid UTF-8 (decoded lossily) are shown as their encoded labelhash', () => {
    const raw = new Uint8Array([0x61, 0xff, 0x62]) // 'a', a lone 0xff, 'b'
    const hash = keccak256(raw)
    const decoded = bytesToString(raw) // 'a\ufffdb', which hashes to something else
    expect(labelFields(decoded, hash, 'eth')).toEqual({ label: null, name: `[${hash.slice(2)}].eth` })
    expect(bytesToPacket(new Uint8Array([3, ...raw, 3, 0x65, 0x74, 0x68, 0]))).toBe(`[${hash.slice(2)}].eth`)
    // A real U+FFFD (valid UTF-8) is kept.
    expect(labelFields('a\ufffdb', labelhash('a\ufffdb'), 'eth').label).toBe('a\ufffdb')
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

describe('normalization', () => {
  test('normalizeName applies ENSIP-15 and keeps encoded labelhashes', () => {
    const hash = labelhash('x').slice(2)
    expect(normalizeName('Nick.ETH')).toBe('nick.eth')
    expect(normalizeName(`[${hash.toUpperCase()}].eth`)).toBe(`[${hash}].eth`)
    for (const bad of ['a_b.eth', 'nick.eth.', '.eth', 'a..eth']) expect(() => normalizeName(bad)).toThrow()
  })

  test('isNormalized', () => {
    expect(isNormalized('nick.eth')).toBe(true)
    expect(isNormalized('Nick.eth')).toBe(false)
    expect(isNormalized(`[${labelhash('x').slice(2)}].eth`)).toBe(false)
    expect(isNormalized(null)).toBe(false)
  })
})
