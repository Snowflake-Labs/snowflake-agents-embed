import { describe, expect, it } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { buildPbiviz, validateOptions } from './package-pbiviz.mjs'

const input = {
  pbiviz: { visual: { guid: 'G1', version: '1.0.0.0' }, apiVersion: '5.11.0', author: {} },
  capabilities: { privileges: [{ name: 'WebAccess', essential: true, parameters: ['__EDGE_URL__'] }, { name: 'AADAuthentication', essential: true, parameters: { COM: '__AAD_RESOURCE_URI__' } }] },
  js: "var e='__POWERBI_EDGE_URL__',m=\"__POWERBI_AUTH_MODE__\",s='__POWERBI_SHARED_SECRET__'",
  css: '.a{}',
  iconPng: new Uint8Array([1, 2, 3]),
}
const files = (z) => Object.fromEntries(Object.entries(unzipSync(z)).map(([k, v]) => [k, strFromU8(v)]))

describe('package-pbiviz', () => {
  it('stamps entra-sso builds', () => {
    const f = files(buildPbiviz(input, { edgeUrl: 'https://edge.example.com/', authMode: 'entra-sso', aadResourceUri: 'api://x' }))
    expect(Object.keys(f).sort()).toEqual(['package.json', 'resources/G1.pbiviz.json'])
    const r = JSON.parse(f['resources/G1.pbiviz.json'])
    expect(r.capabilities.privileges[0].parameters).toEqual(['https://edge.example.com'])
    expect(r.capabilities.privileges[1].parameters).toEqual({ COM: 'api://x' })
    expect(r.content.js).toContain('"https://edge.example.com"')
    expect(r.content.js).toContain('"entra-sso"')
    expect(r.content.js).not.toContain('__POWERBI_')
  })

  it('drops the AAD privilege in shared-secret builds', () => {
    const f = files(buildPbiviz(input, { edgeUrl: 'https://e.test', authMode: 'shared-secret', sharedSecret: 'abc', allowSharedSecret: true }))
    const r = JSON.parse(f['resources/G1.pbiviz.json'])
    expect(r.capabilities.privileges.map((p) => p.name)).toEqual(['WebAccess'])
    expect(r.content.js).toContain('"abc"')
  })

  it('gateway builds carry no secret and no AAD privilege', () => {
    const f = files(buildPbiviz(input, { edgeUrl: 'https://e.test', authMode: 'gateway', sharedSecret: 'leak', aadResourceUri: 'api://leak' }))
    const raw = f['resources/G1.pbiviz.json']
    const r = JSON.parse(raw)
    expect(r.capabilities.privileges.map((p) => p.name)).toEqual(['WebAccess'])
    expect(r.content.js).toContain('"gateway"')
    expect(raw).not.toMatch(/leak|__POWERBI_/)
  })

  it('stamps minified template-literal placeholders and fails on leftovers', () => {
    const js = 'x={edgeUrl:`__POWERBI_EDGE_URL__`,authMode:`__POWERBI_AUTH_MODE__`,sharedSecret:`__POWERBI_SHARED_SECRET__`}'
    const f = files(buildPbiviz({ ...input, js }, { edgeUrl: 'https://e.test', authMode: 'shared-secret', sharedSecret: 'abc', allowSharedSecret: true }))
    expect(JSON.parse(f['resources/G1.pbiviz.json']).content.js).toBe('x={edgeUrl:"https://e.test",authMode:"shared-secret",sharedSecret:"abc"}')
    expect(() => buildPbiviz({ ...input, js: 'a=__POWERBI_EDGE_URL__' }, { edgeUrl: 'https://e.test', authMode: 'shared-secret', sharedSecret: 'abc', allowSharedSecret: true })).toThrow(/unreplaced/)
  })

  it('validates options', () => {
    expect(() => validateOptions({})).toThrow(/EDGE_URL/)
    expect(() => validateOptions({ edgeUrl: 'http://x.com' })).toThrow(/https/)
    expect(() => validateOptions({ edgeUrl: 'https://x.com/p', aadResourceUri: 'a' })).toThrow(/bare/)
    expect(() => validateOptions({ edgeUrl: 'https://x.com' })).toThrow(/AAD_RESOURCE_URI/)
    expect(() => validateOptions({ edgeUrl: 'https://x.com', authMode: 'shared-secret', allowSharedSecret: true })).toThrow(/SHARED_SECRET/)
    expect(() => validateOptions({ edgeUrl: 'https://x.com', authMode: 'shared-secret', sharedSecret: 's' })).toThrow(/ALLOW_POWERBI_SHARED_SECRET_BUILD/)
    expect(() => validateOptions({ edgeUrl: 'https://x.com', authMode: 'x' })).toThrow(/AUTH_MODE/)
  })
})
