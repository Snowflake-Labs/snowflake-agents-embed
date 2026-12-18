import { existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { DEFAULT_INIT, bridgeScript } from '../../../apps/servicenow/e2e/harness/fakeBridgePage.js'
import { authFile, bridgeUrl } from '../../../apps/servicenow/e2e/load-env.js'
import { e2eIncident } from '../../../apps/servicenow/e2e/live/instance.js'
import type { Ext, HostAdapter } from './types.js'

export const SERVICENOW_SPA_ORIGIN = process.env.E2E_SERVICENOW_SPA_URL ?? 'http://localhost:5178'
export const SERVICENOW_PARENT_ORIGIN = 'http://localhost:4191'

const SERVICE_MODES = ['pat', 'keypair-service', 'local-pat']

const composerOf = (ext: Ext) =>
  ext.getByTestId('lexical-composer-input').or(ext.getByPlaceholder('Ask anything...')).or(ext.getByLabel('Message')).first()

/** The deployed bridge page (x_<scope>_chat.do), top-level, on an e2e incident, framing the run edge. */
export function servicenowBridgeHost(mode: string): HostAdapter {
  return {
    name: 'servicenow',
    mode,
    notApplicable: SERVICE_MODES.includes(mode) ? ['F9'] : [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      if (!existsSync(authFile('agent'))) throw new Error(`no ServiceNow session at ${authFile('agent')}; run the setup project first`)
      const sysId = await e2eIncident()
      // The composer renders before the session mint finishes; a send before /api/agents answers is lost.
      const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 90_000 })
      await page.goto(bridgeUrl({ table: 'incident', sys_id: sysId, fields: 'short_description,priority' }), { waitUntil: 'domcontentloaded' })
      const app = page.frameLocator('iframe.sfa-frame').first()
      await expect(composerOf(app)).toBeVisible({ timeout: 90_000 })
      await ready
      return app
    },
  }
}

/** The SPA on Vite under /embed/ behind a fake bridge page at :4191, talking to a loopback servicenow-server in local-pat. */
export function servicenowLocalPatHost(): HostAdapter {
  return {
    name: 'servicenow',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      const src = `${SERVICENOW_SPA_ORIGIN}/embed/?inst=${encodeURIComponent(SERVICENOW_PARENT_ORIGIN)}`
      const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="spa" src="${src}"></iframe>
<script>window.__cfg = ${JSON.stringify({ init: DEFAULT_INIT }).replace(/</g, '\\u003c')};(${bridgeScript.toString()})()</script>`
      await page.route(`${SERVICENOW_PARENT_ORIGIN}/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
      // local-pat has no edge: answer the edge-only routes; the loopback server ignores the placeholder session.
      await page.route(
        (u) => u.origin === SERVICENOW_SPA_ORIGIN && u.pathname === '/session/info',
        (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mode: 'local-pat', perUserHistory: false }) }),
      )
      await page.route(
        (u) => u.origin === SERVICENOW_SPA_ORIGIN && u.pathname === '/session/service',
        (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ session: 'local-pat', expiresIn: 3600 }) }),
      )
      await page.goto(`${SERVICENOW_PARENT_ORIGIN}/`)
      const app = page.frameLocator('#spa')
      await expect(composerOf(app)).toBeVisible({ timeout: 60_000 })
      return app
    },
  }
}
