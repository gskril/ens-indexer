import { expect, test } from 'bun:test'
import { createApi, isMissingTable } from '../src/api.ts'

// A query on a view the live build doesn't publish yet, as Postgres reports it.
const missing = Object.assign(new Error('relation "public.v2Migration" does not exist'), { errno: '42P01' })
const db = new Proxy({}, { get: () => () => { throw missing } }) as any

test('a table the live build lacks is a 503, not a 500', async () => {
  const res = await createApi(() => db).fetch(new Request('http://x/v2/migrations'))
  expect(res.status).toBe(503)
  expect(res.headers.get('retry-after')).toBe('60')
})

test('isMissingTable matches only undefined_table', () => {
  expect(isMissingTable(missing)).toBe(true)
  expect(isMissingTable(new Error('relation "x" does not exist'))).toBe(true)
  expect(isMissingTable(new Error('column "x" does not exist'))).toBe(false)
  expect(isMissingTable(new Error('boom'))).toBe(false)
})
