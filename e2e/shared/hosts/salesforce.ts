import { existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { DEFAULT_INIT, parentScript } from '../../../apps/salesforce/e2e/harness/fakeLwcParent.js'
import { SF_AUTH_FILE, lightningUrl } from '../../../apps/salesforce/e2e/load-env.js'
import type { Ext, HostAdapter } from './types.js'

export const SALESFORCE_SPA_ORIGIN = process.env.E2E_SALESFORCE_SPA_URL ?? 'http://localhost:5176'
export const SALESFORCE_PARENT_ORIGIN = 'http://localhost:4181'

const composerOf = (ext: Ext) =>
  ext.getByTestId('lexical-composer-input').or(ext.getByPlaceholder('Ask anything...')).or(ext.getByLabel('Message')).first()

/** Real Lightning record page hosting the deployed component (worker or node-edge). */
export function salesforceLightningHost(mode: string): HostAdapter {
  return {
    name: 'salesforce',
    mode,
    notApplicable: [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      if (!existsSync(SF_AUTH_FILE)) throw new Error(`no Salesforce session at ${SF_AUTH_FILE}; run the auth setup first`)
      // The composer renders before the JWT exchange finishes; a send before /api/agents answers is lost.
      const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 90_000 })
      await page.goto(lightningUrl(), { waitUntil: 'domcontentloaded' })
      const app = page.frameLocator('iframe[title="Snowflake Agents"]').first()
      await expect(composerOf(app)).toBeVisible({ timeout: 90_000 })
      await ready
      return app
    },
  }
}

/** The SPA on Vite behind a fake LWC parent at :4181, talking to a loopback salesforce-server in local-pat. */
export function salesforceLocalPatHost(): HostAdapter {
  return {
    name: 'salesforce',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      const query = `lex=${encodeURIComponent(SALESFORCE_PARENT_ORIGIN)}&edge=${encodeURIComponent(SALESFORCE_SPA_ORIGIN)}`
      const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="spa" src="${SALESFORCE_SPA_ORIGIN}/index.html?${query}"></iframe>
<script>window.__cfg = ${JSON.stringify({ init: DEFAULT_INIT }).replace(/</g, '\\u003c')};(${parentScript.toString()})()</script>`
      await page.route(`${SALESFORCE_PARENT_ORIGIN}/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
      // local-pat has no edge: mint a placeholder session; the loopback server ignores it.
      await page.route(
        (u) => u.origin === SALESFORCE_SPA_ORIGIN && u.pathname === '/session/service',
        (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ session: 'local-pat', expiresIn: 3600 }) }),
      )
      await page.goto(`${SALESFORCE_PARENT_ORIGIN}/`)
      const app = page.frameLocator('#spa')
      await expect(composerOf(app)).toBeVisible({ timeout: 60_000 })
      return app
    },
  }
}
