import { describe, it, expect } from 'vitest'
import { isTrustedParentOrigin, readPageParams } from './params.js'

const INST = 'https://dev1.service-now.com'

describe('isTrustedParentOrigin', () => {
  it('accepts a bare https origin that matches the framing origin', () => {
    expect(isTrustedParentOrigin(INST, INST, false)).toBe(true)
    expect(isTrustedParentOrigin('https://support.example.com', undefined, false)).toBe(true)
  })
  it('rejects a mismatch with the reported ancestor', () => {
    expect(isTrustedParentOrigin(INST, 'https://evil.example', false)).toBe(false)
  })
  it('rejects paths, credentials, http and junk', () => {
    for (const v of [`${INST}/now`, 'https://u:p@dev1.service-now.com', 'http://dev1.service-now.com', 'nope', 'javascript:alert(1)']) {
      expect(isTrustedParentOrigin(v, undefined, false)).toBe(false)
    }
  })
  it('allows http localhost only when local parents are allowed', () => {
    expect(isTrustedParentOrigin('http://localhost:5179', undefined, true)).toBe(true)
    expect(isTrustedParentOrigin('http://localhost:5179', undefined, false)).toBe(false)
    expect(isTrustedParentOrigin('http://evil.example', undefined, true)).toBe(false)
  })
})

describe('readPageParams', () => {
  it('reads ?inst=', () => {
    expect(readPageParams(`?inst=${encodeURIComponent(INST)}`).parentOrigin).toBe(INST)
    expect(readPageParams('?inst=http%3A%2F%2Fevil.example').parentOrigin).toBeNull()
    expect(readPageParams('').parentOrigin).toBeNull()
  })
})
