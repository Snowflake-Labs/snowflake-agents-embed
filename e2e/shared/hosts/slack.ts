import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { mintRedeemCode } from '../../../packages/slack-edge/src/session.js'
import { e2eIdentity, edgeSessionSecret, edgeUrl } from '../../../apps/slack/e2e/load-env.js'
import type { Ext, HostAdapter } from './types.js'

/** The local-pat stack (playwright.config.ts starts it): Node edge on :5177 in front of slack-server. Dummy secrets. */
export const SLACK_LOCAL_ORIGIN = process.env.E2E_SLACK_SPA_URL ?? 'http://localhost:5177'
export const LOCAL_TEAM = 'T0LOCALE2E'
export const LOCAL_EDGE_SECRET = 'e2e-local-edge-session-secret-0000000000'
export const LOCAL_SHARED_SECRET = 'e2e-local-shared-secret-000000000000'

const composerOf = (ext: Ext) =>
  ext.getByTestId('lexical-composer-input').or(ext.getByPlaceholder('Ask anything...')).or(ext.getByLabel('Message')).first()

/**
 * Sign in the way the edge ends Sign in with Slack: a one-time `/#code=` the SPA redeems at
 * /session/redeem. The code is minted here with the edge secret, so no Slack OAuth round trip.
 */
async function openSpa(page: Page, origin: string, code: string): Promise<Ext> {
  // The composer renders before the first /api/agents answers; a send before then is lost.
  const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 90_000 })
  await page.goto(`${origin}/#code=${encodeURIComponent(code)}`, { waitUntil: 'domcontentloaded' })
  const app = page.mainFrame()
  await expect(composerOf(app)).toBeVisible({ timeout: 90_000 })
  await ready
  return app
}

const now = () => Math.floor(Date.now() / 1000)

/** The deployed SPA at EDGE_PUBLIC_URL (worker or node-edge). The test user must have linked once in per-user modes. */
export function slackSpaHost(mode: string): HostAdapter {
  return {
    name: 'slack',
    mode,
    notApplicable: [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      const code = await mintRedeemCode({ ...e2eIdentity(), n: 'E2E User', a: now() }, edgeSessionSecret())
      return openSpa(page, edgeUrl(), code)
    },
  }
}

/** The SPA from the loopback local-pat stack. No Slack sign-in, so no per-user link (F9). */
export function slackLocalPatHost(): HostAdapter {
  return {
    name: 'slack',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      const code = await mintRedeemCode({ t: LOCAL_TEAM, u: 'U0LOCALE2E', n: 'E2E User', a: now() }, LOCAL_EDGE_SECRET)
      return openSpa(page, SLACK_LOCAL_ORIGIN, code)
    },
  }
}
