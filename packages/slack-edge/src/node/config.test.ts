import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = {
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: 'e'.repeat(32),
  SLACK_SIGNING_SECRET: 'sig',
  SLACK_SHARED_SECRET: 's'.repeat(32),
  SLACK_TEAM_ID: 'T0TEAM',
  BOT_LINK_SECRET: 'l'.repeat(32),
}

describe('loadNodeConfig', () => {
  it('applies defaults', () => {
    const c = loadNodeConfig(base)
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', distRoot: '/app/dist', dataDir: '/data', port: 8080 })
    expect(c.env).toMatchObject({ SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: 'https://edge.example' })
  })

  it('lists missing required keys', () => {
    expect(() => loadNodeConfig({ PUBLIC_ORIGIN: 'https://edge.example' })).toThrow('SPCS_BASE, SPCS_PAT, EDGE_SESSION_SECRET, SLACK_SIGNING_SECRET, SLACK_SHARED_SECRET, SLACK_TEAM_ID')
  })

  it('rejects a bad mode, a per-user mode without BOT_LINK_SECRET and short secrets', () => {
    expect(() => loadNodeConfig({ ...base, SLACK_AUTH_MODE: 'nope' })).toThrow('SLACK_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, BOT_LINK_SECRET: undefined })).toThrow('BOT_LINK_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
    expect(() => loadNodeConfig({ ...base, BOT_LINK_SECRET: 'short' })).toThrow('at least 32')
    expect(() => loadNodeConfig({ ...base, SLACK_SHARED_SECRET: 'short' })).toThrow('at least 32')
    expect(() => loadNodeConfig({ ...base, SLACK_TEAM_ID: 'general' })).toThrow('SLACK_TEAM_ID')
  })

  it('allows a service mode without BOT_LINK_SECRET and passes the Slack env through', () => {
    const c = loadNodeConfig({
      ...base,
      BOT_LINK_SECRET: undefined,
      SLACK_AUTH_MODE: 'pat',
      SLACK_DIST_ROOT: '/srv/dist',
      DATA_DIR: '/srv/data',
      EDGE_PUBLIC_URL: 'https://public.example',
    })
    expect(c).toMatchObject({ distRoot: '/srv/dist', dataDir: '/srv/data' })
    expect(c.env).toMatchObject({ SLACK_AUTH_MODE: 'pat', SLACK_TEAM_ID: 'T0TEAM', EDGE_PUBLIC_URL: 'https://public.example' })
  })
})
