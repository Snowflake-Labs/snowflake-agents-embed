// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { authMode, configuredEmbedOrigins, isEmbedOrigin, isSameOriginCall, isServiceMode, isUserTokenMode } from './origin'
import { browser, EDGE, PARENT } from './test-helpers'

const env = { SPCS_BASE: 'x', SPCS_PAT: 'y', ALLOWED_EMBED_ORIGINS: `${PARENT}, https://b.example/, *, null, http://plain.example, https://*.wild.example` }

describe('embed origins', () => {
  it('keeps only bare https origins', () => {
    expect(configuredEmbedOrigins(env)).toEqual([PARENT, 'https://b.example'])
  })
  it('refuses null, missing, unlisted and localhost unless the dev flag is set', () => {
    expect(isEmbedOrigin(PARENT, env)).toBe(true)
    for (const o of ['null', '', null, undefined, 'https://evil.example', 'http://localhost:5173']) expect(isEmbedOrigin(o, env)).toBe(false)
    const dev = { ...env, WEB_SDK_ALLOW_LOCALHOST_ORIGIN: '1' }
    expect(isEmbedOrigin('http://localhost:5173', dev)).toBe(true)
    expect(isEmbedOrigin('http://127.0.0.1:8080', dev)).toBe(true)
    expect(isEmbedOrigin('http://localhost:5173/x', dev)).toBe(false)
    expect(isEmbedOrigin('http://localhost.evil.example', dev)).toBe(false)
  })
})

describe('auth mode', () => {
  it('defaults to embedder-jwt and fails closed on an unknown value', () => {
    expect(authMode({})).toBe('embedder-jwt')
    expect(authMode({ WEB_SDK_AUTH_MODE: 'oidc' })).toBe('oidc')
    expect(authMode({ WEB_SDK_AUTH_MODE: 'nope' })).toBeNull()
    expect(isUserTokenMode('oidc')).toBe(true)
    expect(isServiceMode('pat')).toBe(true)
    expect(isServiceMode(null)).toBe(false)
  })
})

describe('isSameOriginCall', () => {
  const url = new URL(EDGE)
  it('accepts a same-origin browser call and refuses cross-site ones', () => {
    expect(isSameOriginCall(browser('/api/x', { method: 'POST' }), url)).toBe(true)
    expect(isSameOriginCall(browser('/api/x', { origin: PARENT, site: 'cross-site' }), url)).toBe(false)
    expect(isSameOriginCall(browser('/api/x', { origin: EDGE, site: 'cross-site' }), url)).toBe(false)
    expect(isSameOriginCall(browser('/api/x', { origin: 'null' }), url)).toBe(false)
  })
  it('accepts a same-origin GET without Origin only on Sec-Fetch-Site', () => {
    expect(isSameOriginCall(browser('/api/x', { origin: null }), url)).toBe(true)
    expect(isSameOriginCall(browser('/api/x', { origin: null, site: null }), url)).toBe(false)
    expect(isSameOriginCall(browser('/api/x', { origin: null, method: 'POST' }), url)).toBe(false)
  })
  it('strict mode requires Sec-Fetch-Site', () => {
    expect(isSameOriginCall(browser('/s', { site: null }), url)).toBe(true)
    expect(isSameOriginCall(browser('/s', { site: null }), url, true)).toBe(false)
  })
})
