import { describe, expect, test } from 'bun:test'

import { createApi } from '../src/api'
import { openapi, schemaDoc } from '../src/docs'

describe('docs', () => {
  test('openapi documents every API route', () => {
    const routes = createApi(() => null as any).routes.map((r) => r.path.replace(/:(\w+)/g, '{$1}'))
    const paths = Object.keys(openapi().paths)
    for (const r of routes) expect(paths).toContain(r)
  })

  test('schema doc describes every column', () => {
    const doc = schemaDoc({ liveBuild: 'a', building: ['b'], pgSchema: 'public', views: new Set(['name']) })
    expect(doc.tables.find((t) => t.name === 'name')?.live).toBe(true)
    expect(doc.tables.find((t) => t.name === 'v2Name')?.live).toBe(false)
    for (const t of doc.tables) for (const c of t.columns) expect(c.description, `${t.name}.${c.name}`).toBeTruthy()
  })
})
