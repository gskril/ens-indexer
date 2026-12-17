import { describe, expect, test } from 'bun:test'

import { createSqlHandler, parseApiKeys } from '../src/sql'

describe('parseApiKeys', () => {
  test('splits, trims and drops empty entries', () => {
    expect(parseApiKeys('a, b ,,c,')).toEqual(['a', 'b', 'c'])
    expect(parseApiKeys('single')).toEqual(['single'])
    expect(parseApiKeys('')).toEqual([])
    expect(parseApiKeys(' , ')).toEqual([])
    expect(parseApiKeys(undefined)).toEqual([])
  })
})

describe('createSqlHandler auth', () => {
  // The pool connects lazily, so requests rejected before a query never touch the database.
  const handle = createSqlHandler({ url: 'postgres://127.0.0.1:1/none', apiKeys: ['key-one', 'key-two'] })
  const req = (headers: Record<string, string>) => new Request('http://x/internal/sql', { method: 'GET', headers })

  test('rejects a missing or wrong key', async () => {
    expect((await handle(req({}))).status).toBe(401)
    expect((await handle(req({ 'x-api-key': 'key-three' }))).status).toBe(401)
    expect((await handle(req({ 'x-api-key': 'key-one,key-two' }))).status).toBe(401)
  })

  test('accepts any configured key, by header or bearer', async () => {
    // Past auth, GET on /internal/sql is a 405.
    expect((await handle(req({ 'x-api-key': 'key-one' }))).status).toBe(405)
    expect((await handle(req({ authorization: 'Bearer key-two' }))).status).toBe(405)
  })

  test('needs at least one key', () => {
    expect(() => createSqlHandler({ url: 'postgres://127.0.0.1:1/none', apiKeys: [] })).toThrow()
  })
})
