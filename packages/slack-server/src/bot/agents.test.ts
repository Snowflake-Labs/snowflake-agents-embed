// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { AGENT, config, makeDeps, PAT_ENV } from '../test/helpers.js'
import { authorizeAgent, availableAgents, isChannelAdmin, pickAgent } from './agents.js'

const list = vi.hoisted(() => vi.fn(async () => [{ fqn: 'D.S.LISTED' }]))
vi.mock('@snowflake-agents-embed/cortex-server/snowflake/list-agents', () => ({ listAgentsForUser: list }))

const STATIC_ENV = { ...PAT_ENV, AGENT_ALLOW_LIST: JSON.stringify([{ fqn: AGENT }, { fqn: 'OTHER.AGENTS.SALES' }]) }
const cred = { token: 'tok', tokenType: 'OAUTH' as const }
const where = { teamId: 'T1', channelId: 'C1', userId: 'U1', personal: false }

describe('pickAgent', () => {
  it('a channel uses its default, not a member’s personal choice', async () => {
    const deps = makeDeps()
    await deps.state.setUserAgent('T1', 'U1', 'A.B.MINE')
    expect(await pickAgent(deps, where)).toBe(AGENT)
    await deps.state.setChannelAgent('T1', 'C1', 'A.B.CHAN')
    expect(await pickAgent(deps, where)).toBe('A.B.CHAN')
  })

  it('choices are scoped per team and per channel', async () => {
    const deps = makeDeps()
    await deps.state.setChannelAgent('T2', 'C1', 'A.B.T2')
    await deps.state.setChannelAgent('T1', 'C2', 'A.B.C2')
    expect(await pickAgent(deps, where)).toBe(AGENT)
    await deps.state.setUserAgent('T1', 'U2', 'A.B.U2')
    expect(await pickAgent(deps, { ...where, personal: true })).toBe(AGENT)
  })
})

describe('authorizeAgent', () => {
  it('static mode allows only the allow-list', () => {
    const deps = makeDeps({ cfg: config(STATIC_ENV) })
    expect(authorizeAgent(deps, AGENT)).toMatchObject({ ok: true, fqn: AGENT })
    expect(authorizeAgent(deps, 'OTHER.AGENTS.SALES')).toMatchObject({ ok: true })
    expect(authorizeAgent(deps, 'EVIL.AGENTS.X')).toMatchObject({ ok: false, status: 403 })
  })

  it('dynamic mode leaves access to Snowflake but still rejects a malformed FQN', () => {
    const deps = makeDeps()
    expect(authorizeAgent(deps, 'ANY.AGENTS.X')).toMatchObject({ ok: true })
    expect(authorizeAgent(deps, 'not-an-fqn')).toMatchObject({ ok: false, status: 400 })
    expect(authorizeAgent(deps, 'A..C')).toMatchObject({ ok: false, status: 400 })
  })
})

describe('availableAgents', () => {
  it('static mode never calls SHOW AGENTS', async () => {
    list.mockClear()
    expect(await availableAgents(makeDeps({ cfg: config(STATIC_ENV) }), cred)).toHaveLength(2)
    expect(list).not.toHaveBeenCalled()
  })

  it('dynamic mode lists as the caller and degrades to none on failure without leaking the token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    list.mockClear()
    expect(await availableAgents(makeDeps(), cred)).toEqual([{ fqn: 'D.S.LISTED' }])
    expect(list).toHaveBeenCalledWith('myorg-myacct', cred)
    list.mockRejectedValueOnce('boom')
    expect(await availableAgents(makeDeps(), cred)).toEqual([])
    expect(warn.mock.calls.flat().join(' ')).not.toContain('tok')
    warn.mockRestore()
  })
})

describe('isChannelAdmin', () => {
  it('an allow-listed admin needs no users.info lookup', async () => {
    const deps = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_CHANNEL_ADMINS: 'U9,U8' }) })
    expect(await isChannelAdmin(deps, deps.fake, 'U8')).toBe(true)
    expect(deps.fake.methods()).toEqual([])
    deps.fake.results['users.info'] = { user: { is_admin: true } }
    expect(await isChannelAdmin(deps, deps.fake, 'U1')).toBe(true)
    expect(deps.fake.last('users.info')).toEqual({ user: 'U1' })
  })
})
