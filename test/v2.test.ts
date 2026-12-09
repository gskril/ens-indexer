import { describe, expect, test } from 'bun:test'
import { labelhash, namehash } from 'viem/ens'

import { childNode, labelIdOf, nextVersion, ROOT_NODE, versionOf } from '../src/v2'

describe('labelIdOf', () => {
  const hash = BigInt(labelhash('nick'))
  const base = hash - (hash & 0xffffffffn)

  test('zeroes the 32-bit version of a labelhash, token id or resource', () => {
    expect(BigInt(labelIdOf(hash))).toBe(base)
    expect(labelIdOf(base + 7n)).toBe(labelIdOf(hash))
    expect(labelIdOf(base + 0xffffffffn)).toBe(labelIdOf(hash))
  })

  test('returns a 32-byte hex string', () => {
    expect(labelIdOf(5n)).toBe(`0x${'0'.repeat(64)}`)
    expect(labelIdOf(hash)).toHaveLength(66)
  })

  test('versionOf reads the low 32 bits', () => {
    expect(versionOf(base + 3n)).toBe(3)
  })
})

describe('childNode', () => {
  test('matches namehash from the root down', () => {
    const eth = childNode(ROOT_NODE, labelhash('eth'))
    expect(eth).toBe(namehash('eth'))
    expect(childNode(childNode(eth, labelhash('nick')), labelhash('sub'))).toBe(namehash('sub.nick.eth'))
  })
})

describe('nextVersion', () => {
  test('increments the low 32 bits and wraps', () => {
    const base = BigInt(labelIdOf(BigInt(labelhash('m'))))
    expect(nextVersion(base)).toBe(base + 1n)
    expect(nextVersion(base + 0xffffffffn)).toBe(base)
  })
})
