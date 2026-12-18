import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { DEFAULT_SEED, installFakeTableau } from '../../../apps/tableau/e2e/harness/fakeTableau.js'
import { cloudUrl } from '../../../apps/tableau/e2e/load-env.js'
import { openOverview } from '../../../apps/tableau/e2e/helpers/extension.js'
import type { Ext, HostAdapter } from './types.js'

export const TABLEAU_LOCAL_ORIGIN = process.env.E2E_TABLEAU_SPA_URL ?? 'http://localhost:5174'
export const TABLEAU_AUTH_FILE = resolve(process.cwd(), 'apps/tableau/e2e/.auth/user.json')

/** Real Tableau Cloud dashboard hosting the deployed extension. Any cloud auth mode. */
export function tableauCloudHost(mode: string): HostAdapter {
  return {
    name: 'tableau',
    mode,
    notApplicable: [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    open: (page: Page): Promise<Ext> => openOverview(page, cloudUrl()),
  }
}

/** The extension SPA on Vite :5174 with a fake window.tableau, talking to a local-pat tableau-server. */
export function tableauLocalPatHost(): HostAdapter {
  return {
    name: 'tableau',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      await page.addInitScript(installFakeTableau, DEFAULT_SEED)
      await page.route(
        (u) => u.origin === TABLEAU_LOCAL_ORIGIN && u.pathname.startsWith('/lib/tableau.extensions'),
        (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* e2e: fake installed by init script */' }),
      )
      // No edge: a 404 flips the SPA into direct mode against the Vite /api proxy.
      await page.route(
        (u) => u.origin === TABLEAU_LOCAL_ORIGIN && u.pathname.startsWith('/session/'),
        (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no edge"}' }),
      )
      await page.goto(`${TABLEAU_LOCAL_ORIGIN}/`, { waitUntil: 'domcontentloaded' })
      const composer = page
        .getByTestId('lexical-composer-input')
        .or(page.getByPlaceholder('Ask anything...'))
        .or(page.getByLabel('Message'))
        .first()
      await expect(composer).toBeVisible({ timeout: 60_000 })
      return page.mainFrame()
    },
  }
}
