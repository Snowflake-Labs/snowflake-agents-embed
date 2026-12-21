// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { AGENT, caller, config, EDGE, makeDeps, PAT_ENV, signedOut } from '../test/helpers.js'
import { publishHome, sendSignIn, signInPrompt, NO_LINK_COPY } from './home.js'
import { writebackScope } from './writeback.js'

vi.mock('@snowflake-agents-embed/cortex-server/snowflake/list-agents', () => ({ listAgentsForUser: vi.fn(async () => [{ fqn: 'D.S.LISTED' }]) }))

const STATIC_ENV = { ...PAT_ENV, AGENT_ALLOW_LIST: JSON.stringify([{ fqn: AGENT, displayName: 'Superstore' }]) }
const OAUTH_STATIC = { ...STATIC_ENV, SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: EDGE }
const WB_ENV = { ...OAUTH_STATIC, SLACK_ALLOW_WRITEBACK: 'true', SLACK_WRITEBACK_KINDS: 'postMessage,createCanvas' }

type Blk = { type: string; text?: { text?: string }; accessory?: { value?: string; action_id?: string }; elements?: { action_id?: string; url?: string }[] }
const home = (deps: ReturnType<typeof makeDeps>) => (deps.fake.last('views.publish') as { user_id: string; view: { type: string; blocks: Blk[] } })
const blockText = (deps: ReturnType<typeof makeDeps>) => JSON.stringify(home(deps).view.blocks)

describe('signInPrompt', () => {
  it('a credentialed caller has no link to offer', () => {
    expect(JSON.stringify(signInPrompt(caller()))).toContain(NO_LINK_COPY)
  })
})

describe('sendSignIn', () => {
  it('posts to a DM without a thread, and threads the ephemeral only when asked', async () => {
    const deps = makeDeps()
    await sendSignIn(deps, caller({ identity: signedOut('https://e.example.com/l') }), 'D1', '2.2')
    expect(deps.fake.last('chat.postMessage')).toMatchObject({ channel: 'D1', thread_ts: '2.2', text: 'Sign in to Snowflake' })
    expect(deps.fake.last('chat.postMessage')).not.toHaveProperty('user')
    await sendSignIn(deps, caller({ identity: signedOut('https://e.example.com/l') }), 'C1')
    const eph = deps.fake.last('chat.postEphemeral')!
    expect(eph).toMatchObject({ channel: 'C1', user: 'U1' })
    expect(eph).not.toHaveProperty('thread_ts')
    expect(JSON.stringify(eph.blocks)).toContain('https://e.example.com/l')
  })
})

describe('publishHome', () => {
  it('publishes to the caller with the agent picker, web app and sign-out buttons when signed in', async () => {
    const deps = makeDeps({ cfg: config(OAUTH_STATIC) })
    await publishHome(deps, caller())
    const h = home(deps)
    expect(h.user_id).toBe('U1')
    expect(h.view.type).toBe('home')
    const actions = h.view.blocks.find((b) => b.type === 'actions')!
    expect(actions.elements!.map((e) => e.url).filter(Boolean)).toEqual([EDGE])
    expect(blockText(deps)).toContain('Sign out of Snowflake')
    expect(blockText(deps)).toContain('Superstore')
  })

  it('a not-linked user without a link is told to send a message, and sees no agents', async () => {
    const deps = makeDeps({ cfg: config(OAUTH_STATIC) })
    await publishHome(deps, caller({ identity: signedOut() }))
    expect(blockText(deps)).toContain('Send me a message to sign in to Snowflake.')
    expect(blockText(deps)).not.toContain('Superstore')
  })

  it('shared-credential modes show the picker and no sign-out', async () => {
    const deps = makeDeps({ cfg: config(STATIC_ENV) })
    await publishHome(deps, caller())
    expect(blockText(deps)).toContain('Superstore')
    expect(blockText(deps)).not.toContain('Sign out of Snowflake')
  })

  it('marks the current agent from the user choice', async () => {
    const deps = makeDeps({ cfg: config(OAUTH_STATIC) })
    await deps.state.setUserAgent('T1', 'U1', AGENT)
    await publishHome(deps, caller())
    expect(blockText(deps)).toContain('initial_option')
  })

  describe('DM write-back toggle', () => {
    const toggle = (deps: ReturnType<typeof makeDeps>) => home(deps).view.blocks.find((b) => b.accessory?.action_id && /writeback/i.test(b.accessory.action_id))

    it('is hidden when the admin ceiling allows nothing', async () => {
      const deps = makeDeps({ cfg: config(OAUTH_STATIC) })
      await publishHome(deps, caller())
      expect(toggle(deps)).toBeUndefined()
    })

    it('offers Turn on with the ceiling kinds when the DM setting is unset', async () => {
      const deps = makeDeps({ cfg: config(WB_ENV) })
      await publishHome(deps, caller())
      const t = toggle(deps)!
      expect(t.accessory!.value).toBe('on')
      expect(t.text!.text).toContain('is off')
    })

    it('offers Turn off and lists the effective kinds once the DM opts in', async () => {
      const deps = makeDeps({ cfg: config(WB_ENV) })
      await deps.state.setWriteback('T1', writebackScope(caller(), 'D'), '*')
      await publishHome(deps, caller())
      const t = toggle(deps)!
      expect(t.accessory!.value).toBe('off')
      expect(t.text!.text).toContain('on (postMessage, createCanvas)')
    })

    it('is not shown to a user who must sign in first', async () => {
      const deps = makeDeps({ cfg: config(WB_ENV) })
      await publishHome(deps, caller({ identity: signedOut('https://e.example.com/l') }))
      expect(toggle(deps)).toBeUndefined()
    })
  })
})
