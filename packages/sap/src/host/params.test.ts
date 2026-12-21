import { describe, it, expect } from 'vitest'
import { isTrustedParentOrigin, readPageParams } from './params.js'

const INST = 'https://s4h.sap.example:44300'

describe('isTrustedParentOrigin', () => {
  it('accepts a bare https origin that matches the framing origin', () => {
    expect(isTrustedParentOrigin(INST, INST, false)).toBe(true)
    expect(isTrustedParentOrigin('https://launchpad.example.com', undefined, false)).toBe(true)
  })
  it('rejects a mismatch with the reported ancestor', () => {
    expect(isTrustedParentOrigin(INST, 'https://evil.example', false)).toBe(false)
  })
  it('rejects paths, credentials, http and junk', () => {
    for (const v of [`${INST}/sap/bc/ui2/flp`, 'https://u:p@s4h.sap.example:44300', 'http://s4h.sap.example:44300', 'nope', 'javascript:alert(1)']) {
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
