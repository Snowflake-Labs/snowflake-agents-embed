import { describe, it, expect } from 'vitest'
import { isTrustedParentOrigin, parseEdgeBase, readPageParams } from './params.js'

describe('isTrustedParentOrigin', () => {
  it.each([
    'https://acme.lightning.force.com',
    'https://acme.my.salesforce.com',
    'https://acme.my.salesforce-setup.com',
    'https://acme.builder.salesforce-experience.com',
  ])('accepts %s', (o) => expect(isTrustedParentOrigin(o, false)).toBe(true))

  it.each([
    'http://acme.lightning.force.com',
    'https://evil.com',
    'https://lightning.force.com.evil.com',
    'https://acme.lightning.force.com/path',
    'https://u:p@acme.lightning.force.com',
    'not a url',
    'null',
  ])('rejects %s', (o) => expect(isTrustedParentOrigin(o, false)).toBe(false))

  it('allows localhost over http only when enabled', () => {
    expect(isTrustedParentOrigin('http://localhost:5176', false)).toBe(false)
    expect(isTrustedParentOrigin('http://localhost:5176', true)).toBe(true)
    expect(isTrustedParentOrigin('http://evil.com', true)).toBe(false)
  })
})

describe('parseEdgeBase', () => {
  it('accepts a bare https origin', () => {
    expect(parseEdgeBase('https://edge.example.com', false)).toBe('https://edge.example.com')
    expect(parseEdgeBase('https://edge.example.com/', false)).toBe('https://edge.example.com')
  })
  it('rejects paths, credentials, http and empties', () => {
    for (const v of ['https://edge.example.com/x', 'https://u:p@edge.example.com', 'http://edge.example.com', '', null, 'junk']) {
      expect(parseEdgeBase(v as string | null, false)).toBe('')
    }
  })
  it('allows http localhost when enabled', () => {
    expect(parseEdgeBase('http://127.0.0.1:8787', true)).toBe('http://127.0.0.1:8787')
  })
})

describe('readPageParams', () => {
  it('reads lex and edge', () => {
    const p = readPageParams('?lex=https%3A%2F%2Facme.lightning.force.com&edge=https%3A%2F%2Fedge.example.com')
    expect(p).toEqual({ parentOrigin: 'https://acme.lightning.force.com', edgeBase: 'https://edge.example.com' })
  })
  it('nulls an untrusted lex', () => {
    expect(readPageParams('?lex=https%3A%2F%2Fevil.com').parentOrigin).toBeNull()
    expect(readPageParams('').edgeBase).toBe('')
  })
})
