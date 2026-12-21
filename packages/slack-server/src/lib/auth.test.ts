// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from 'node:crypto'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { config, EDGE, OAUTH_ENV, PAT_ENV } from '../test/helpers.js'
import { fromEdge, serviceCredential, slackCredentialResolver, turnIdentity, type SpaMemberCheck } from './auth.js'

const SECRET = 'x'.repeat(32)

function keypairConfig() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  return config({
    ...PAT_ENV,
    SLACK_AUTH_MODE: 'keypair-service',
    SLACK_ALLOW_KEYPAIR: '1',
    SLACK_SHARED_SECRET: SECRET,
    SNOWFLAKE_USER: 'SVC',
    SNOWFLAKE_PRIVATE_KEY: pem,
  })
}

async function resolve(cfg: ReturnType<typeof config>, headers: Record<string, string> = {}, member?: SpaMemberCheck) {
  const app = new Hono()
  const r = slackCredentialResolver(cfg, member)
  app.get('/', async (c) => c.json(await r.resolve(c)))
  return (await app.request('/', { headers })).json()
}

describe('serviceCredential', () => {
  it('is the PAT in PAT modes and undefined in per-user modes', async () => {
    expect(await serviceCredential(config())!()).toEqual({ token: 'pat-token', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
    expect(serviceCredential(config(OAUTH_ENV))).toBeUndefined()
  })

  it('signs a key-pair JWT in keypair-service mode', async () => {
    expect(await serviceCredential(keypairConfig())!()).toMatchObject({ tokenType: 'KEYPAIR_JWT' })
    await expect(serviceCredential({ ...keypairConfig(), keypair: undefined })!()).rejects.toThrow(/keypair-service/)
  })
})

describe('fromEdge', () => {
  it('matches the shared secret exactly', () => {
    expect(fromEdge(config(), SECRET)).toBe(true)
    expect(fromEdge(config(), 'wrong')).toBe(false)
    expect(fromEdge(config(), null)).toBe(false)
    expect(fromEdge({ ...config(), sharedSecret: '' }, '')).toBe(false)
  })
})

describe('turnIdentity', () => {
  it('uses the service credential in service modes', async () => {
    expect(await turnIdentity(config(), new Headers())).toMatchObject({ kind: 'credential', cred: { token: 'pat-token' } })
    await expect(turnIdentity(config(), new Headers(), undefined)).resolves.toMatchObject({ kind: 'credential' })
    await expect(turnIdentity({ ...config(), serviceToken: undefined }, new Headers())).rejects.toThrow(/No service credential/)
  })

  it('per-user: the forwarded token, else a sign-in link from the code', async () => {
    const cfg = config(OAUTH_ENV)
    const edge = (h: Record<string, string>) => new Headers({ 'X-Agents-Session': SECRET, ...h })
    expect(await turnIdentity(cfg, edge({ 'X-User-Access-Token': ' ut ' }))).toEqual({
      kind: 'credential',
      cred: { token: 'ut', tokenType: 'OAUTH' },
    })
    expect(await turnIdentity(cfg, edge({ 'X-Link-Code': 'abc-123' }))).toEqual({
      kind: 'sign-in',
      signInUrl: `${EDGE}/link/start?code=abc-123`,
    })
    expect(await turnIdentity(cfg, edge({ 'X-Link-Code': 'bad code<>' }))).toEqual({ kind: 'sign-in' })
    expect(await turnIdentity(cfg, edge({}))).toEqual({ kind: 'sign-in' })
    expect(await turnIdentity(cfg, edge({ 'X-Link-Transient': '1', 'X-User-Access-Token': 'ut' }))).toEqual({
      kind: 'sign-in',
      transient: true,
    })
  })

  it('per-user: ignores identity headers without X-Agents-Session', async () => {
    const cfg = config(OAUTH_ENV)
    for (const session of [undefined, 'wrong']) {
      const h = new Headers({ 'X-User-Access-Token': 'ut', 'X-Link-Code': 'abc' })
      if (session) h.set('X-Agents-Session', session)
      expect(await turnIdentity(cfg, h)).toEqual({ kind: 'sign-in' })
    }
  })
})

describe('slackCredentialResolver', () => {
  it('per-user: the edge-attached token or 401', async () => {
    const cfg = config(OAUTH_ENV)
    expect(await resolve(cfg, { 'X-Agents-Session': SECRET, 'X-User-Access-Token': 'ut' })).toEqual({ token: 'ut', tokenType: 'OAUTH' })
    expect(await resolve(cfg, { 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
    expect(await resolve(cfg, { 'X-User-Access-Token': 'ut' })).toEqual({ error: 'Unauthorized', status: 401 })
  })

  it('service modes: always gated by X-Agents-Session', async () => {
    const ok = { 'X-Agents-Session': SECRET }
    for (const mode of ['local-pat', 'pat']) {
      const cfg = config({ ...PAT_ENV, SLACK_AUTH_MODE: mode })
      expect(await resolve(cfg)).toEqual({ error: 'Unauthorized', status: 401 })
      expect(await resolve(cfg, { 'X-Agents-Session': 'wrong' })).toEqual({ error: 'Unauthorized', status: 401 })
      expect(await resolve(cfg, ok)).toMatchObject({ token: 'pat-token' })
    }
    expect(await resolve(keypairConfig(), ok)).toMatchObject({ tokenType: 'KEYPAIR_JWT' })
    expect(await resolve({ ...config(), sharedSecret: '' }, ok)).toEqual({ error: 'Unauthorized', status: 401 })
    expect(await resolve({ ...config(), serviceToken: undefined }, ok)).toEqual({ error: 'Unauthorized', status: 401 })
  })

  it('SPA: the session identity must be a full member of the workspace (S-1)', async () => {
    const cfg = config({ ...PAT_ENV, SLACK_TEAM_ID: 'T1' })
    const seen: string[] = []
    const member: SpaMemberCheck = async (t, u) => (seen.push(`${t}:${u}`), u === 'U1')
    const edge = { 'X-Agents-Session': SECRET }
    expect(await resolve(cfg, { ...edge, 'X-Slack-Team': 'T1', 'X-Slack-User': 'U1' }, member)).toMatchObject({ token: 'pat-token' })
    expect(await resolve(cfg, { ...edge, 'X-Slack-Team': 'T1', 'X-Slack-User': 'UGUEST' }, member)).toEqual({ error: 'not_a_member', status: 403 })
    expect(await resolve(cfg, { ...edge, 'X-Slack-Team': 'TOTHER', 'X-Slack-User': 'U1' }, member)).toEqual({ error: 'not_a_member', status: 403 })
    expect(await resolve(cfg, edge, member)).toEqual({ error: 'Unauthorized', status: 401 })
    expect(seen).toEqual(['T1:U1', 'T1:UGUEST'])
  })
})
