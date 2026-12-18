import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { DEFAULT_SEED, installFakeSigma } from '../../../apps/sigma/e2e/harness/fakeSigma.js'
import { workbookUrl } from '../../../apps/sigma/e2e/load-env.js'
import { openWorkbook } from '../../../apps/sigma/e2e/helpers/extension.js'
import type { Ext, HostAdapter } from './types.js'

export const SIGMA_LOCAL_ORIGIN = process.env.E2E_SIGMA_SPA_URL ?? 'http://localhost:5173'
export const SIGMA_AUTH_FILE = resolve(process.cwd(), 'apps/sigma/e2e/.auth/sigma.json')

/** The persistent Sigma workbook hosting the deployed plugin, opened with the saved SSO session. Any auth mode. */
export function sigmaLiveHost(mode: string): HostAdapter {
  return {
    name: 'sigma',
    mode,
    notApplicable: [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    open: (page: Page): Promise<Ext> => openWorkbook(page, workbookUrl()),
  }
}

/**
 * The plugin SPA on Vite :5173 loaded at top level, with window.parent replaced by an in-process fake Sigma
 * (see harness/fakeSigma.ts), talking to a local-pat sigma-server.
 */
export function sigmaLocalPatHost(): HostAdapter {
  return {
    name: 'sigma',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      await page.addInitScript(installFakeSigma, DEFAULT_SEED)
      // No edge: a 404 flips the SPA into direct mode against the Vite /api proxy.
      await page.route(
        (u) => u.origin === SIGMA_LOCAL_ORIGIN && u.pathname.startsWith('/session/'),
        (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no edge"}' }),
      )
      await page.goto(`${SIGMA_LOCAL_ORIGIN}/`, { waitUntil: 'domcontentloaded' })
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
