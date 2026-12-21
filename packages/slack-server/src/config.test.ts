// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { parseConfig, parseStateTable } from './config.js'
import { BASE_ENV, EDGE, OAUTH_ENV, PAT_ENV } from './test/helpers.js'

const parse = (env: Record<string, string>) => parseConfig(env as NodeJS.ProcessEnv)
const SECRET = 'x'.repeat(32)

describe('parseConfig', () => {
  it('defaults to snowflake-oauth over HTTP and needs the edge URL', () => {
    expect(() => parse(BASE_ENV)).toThrow(/EDGE_PUBLIC_URL is required/)
    const c = parse({ ...BASE_ENV, EDGE_PUBLIC_URL: `${EDGE}/` })
    expect(c.authMode).toBe('snowflake-oauth')
    expect(c.perUser).toBe(true)
    expect(c.transport).toBe('http')
    expect(c.edgePublicUrl).toBe(EDGE)
    expect(c.allowedOrigins).toEqual([EDGE])
    expect(c.host).toBe('127.0.0.1')
    expect(c.hostPublicConfig).toEqual({ authMode: 'snowflake-oauth', perUserHistory: true })
  })

  it('rejects an unknown auth mode and transport', () => {
    expect(() => parse({ ...PAT_ENV, SLACK_AUTH_MODE: 'nope' })).toThrow(/Invalid SLACK_AUTH_MODE/)
    expect(() => parse({ ...PAT_ENV, SLACK_TRANSPORT: 'ws' })).toThrow(/Invalid SLACK_TRANSPORT/)
  })

  it('production needs the team id and durable state (or an explicit single replica)', () => {
    const prod = { ...PAT_ENV, SLACK_AUTH_MODE: 'pat', NODE_ENV: 'production', SLACK_TEAM_ID: 'T0ABC', SLACK_STATE_TABLE: 'DB.S.T' }
    expect(parse(prod).teamId).toBe('T0ABC')
    expect(() => parse({ ...prod, SLACK_TEAM_ID: '' })).toThrow(/SLACK_TEAM_ID is required/)
    expect(() => parse({ ...prod, SLACK_STATE_TABLE: '' })).toThrow(/SLACK_SINGLE_REPLICA/)
    expect(parse({ ...prod, SLACK_STATE_TABLE: '', SLACK_SINGLE_REPLICA: '1' }).singleReplica).toBe(true)
    expect(() => parse({ ...PAT_ENV, SLACK_TEAM_ID: 'acme' })).toThrow(/Slack team id/)
  })

  it('parses lists, ids and the state table', () => {
    const c = parse({ ...PAT_ENV, SLACK_CHANNEL_ADMINS: ' U1, ,U2', SLACK_TEAM_ID: 'T1', SLACK_BOT_USER_ID: 'UB', SLACK_STATE_TABLE: 'DB.S.T' })
    expect(c.channelAdmins).toEqual(['U1', 'U2'])
    expect(c.teamId).toBe('T1')
    expect(c.botUserId).toBe('UB')
    expect(c.stateTable).toBe('DB.S.T')
    expect(c.serviceToken).toBe('pat-token')
    expect(c.allowedOrigins).toEqual([])
  })

  it('validates token prefixes and the edge URL', () => {
    expect(() => parse({ ...PAT_ENV, SLACK_BOT_TOKEN: 'xoxp-1' })).toThrow(/bot token/)
    expect(() => parse({ ...OAUTH_ENV, EDGE_PUBLIC_URL: 'http://edge.example.com' })).toThrow(/bare https origin/)
    expect(() => parse({ ...OAUTH_ENV, EDGE_PUBLIC_URL: `${EDGE}/x` })).toThrow(/bare https origin/)
    expect(() => parse({ ...OAUTH_ENV, EDGE_PUBLIC_URL: 'not a url' })).toThrow(/not a valid URL/)
  })

  it('requires a signing secret over HTTP and the PAT in PAT modes', () => {
    const { SLACK_SIGNING_SECRET: _, ...noSecret } = PAT_ENV
    expect(() => parse(noSecret)).toThrow(/SLACK_SIGNING_SECRET/)
    const { SNOWFLAKE_PAT: __, ...noPat } = PAT_ENV
    expect(() => parse(noPat)).toThrow(/SNOWFLAKE_PAT/)
  })

  it('socket transport: dev only, service modes only, xapp token', () => {
    const socket = { ...PAT_ENV, SLACK_TRANSPORT: 'socket' }
    expect(() => parse(socket)).toThrow(/SLACK_APP_TOKEN/)
    expect(() => parse({ ...socket, SLACK_APP_TOKEN: 'xoxb-1' })).toThrow(/app-level token/)
    const c = parse({ ...socket, SLACK_APP_TOKEN: 'xapp-1', SLACK_SIGNING_SECRET: '' })
    expect(c.appToken).toBe('xapp-1')
    expect(c.signingSecret).toBeUndefined()
    expect(() => parse({ ...OAUTH_ENV, SLACK_TRANSPORT: 'socket', SLACK_APP_TOKEN: 'xapp-1' })).toThrow(/service auth mode/)
    expect(() =>
      parse({ ...socket, SLACK_AUTH_MODE: 'pat', SLACK_SHARED_SECRET: SECRET, SLACK_APP_TOKEN: 'xapp-1', NODE_ENV: 'production' }),
    ).toThrow(/local dev only/)
  })

  it('refuses local-pat in production', () => {
    expect(() => parse({ ...PAT_ENV, NODE_ENV: 'production' })).toThrow()
  })

  it('pat and keypair-service need the shared secret; keypair needs the opt-in', () => {
    for (const mode of ['local-pat', 'pat']) {
      expect(() => parse({ ...PAT_ENV, SLACK_AUTH_MODE: mode, SLACK_SHARED_SECRET: '' })).toThrow(/SLACK_SHARED_SECRET/)
    }
    expect(parse({ ...PAT_ENV, SLACK_AUTH_MODE: 'pat' }).sharedSecret).toBe(SECRET)
    expect(() => parse({ ...OAUTH_ENV, SLACK_SHARED_SECRET: 'short' })).toThrow(/at least 32/)
    expect(() => parse({ ...OAUTH_ENV, SLACK_SHARED_SECRET: '' })).toThrow(/SLACK_SHARED_SECRET/)
    const kp = { ...BASE_ENV, SLACK_AUTH_MODE: 'keypair-service', SLACK_SHARED_SECRET: SECRET, SNOWFLAKE_USER: 'SVC', SNOWFLAKE_PRIVATE_KEY: 'pem' }
    expect(() => parse(kp)).toThrow(/SLACK_ALLOW_KEYPAIR/)
    const c = parse({ ...kp, SLACK_ALLOW_KEYPAIR: '1' })
    expect(c.keypair).toEqual({ user: 'SVC', privateKeyPem: 'pem' })
    expect(c.perUser).toBe(false)
  })

  it('write-back is off by default and the ceiling narrows the kinds', () => {
    expect(parse(PAT_ENV).writeback).toEqual({ allowWriteback: false, writebackKinds: [] })
    const on = parse({ ...PAT_ENV, SLACK_ALLOW_WRITEBACK: 'true', SLACK_WRITEBACK_KINDS: 'openUrl,bogus', SLACK_WRITEBACK_CHANNELS: 'C1AB, G2CD' })
    expect([on.writeback, on.writebackChannels]).toEqual([{ allowWriteback: true, writebackKinds: ['openUrl'] }, ['C1AB', 'G2CD']])
    expect(() => parse({ ...PAT_ENV, SLACK_WRITEBACK_CHANNELS: '#general' })).toThrow(/channel ids/)
  })

  it('honours an explicit ALLOWED_ORIGIN', () => {
    expect(parse({ ...OAUTH_ENV, ALLOWED_ORIGIN: 'https://a.example.com' }).allowedOrigins).toEqual(['https://a.example.com'])
  })
})

describe('parseStateTable', () => {
  it('accepts plain identifiers only', () => {
    expect(parseStateTable(undefined)).toBeUndefined()
    expect(parseStateTable('  ')).toBeUndefined()
    expect(parseStateTable('T')).toBe('T')
    expect(parseStateTable('A.B$.C_1')).toBe('A.B$.C_1')
    for (const bad of ['A.B.C.D', 'A;DROP', '"A"', 'A..B', '1A']) expect(() => parseStateTable(bad)).toThrow(/unquoted identifier/)
  })
})
