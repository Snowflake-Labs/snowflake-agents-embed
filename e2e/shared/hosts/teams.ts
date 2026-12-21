import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { installFakeTeamsHost } from '../teams-fake-host.js'
import type { Ext, HostAdapter } from './types.js'

export type TeamsMode = 'worker' | 'node-edge' | 'local-pat' | 'local-oauth'

export const TEAMS_SSO_FILE = resolve(process.cwd(), 'apps/teams/e2e/.auth/teams-sso.json')

/** Real Entra SSO token harvested by teams-token.setup.ts. Never logged. */
export function readEntraToken(): string {
  let parsed: { token?: string; exp?: number }
  try {
    parsed = JSON.parse(readFileSync(TEAMS_SSO_FILE, 'utf8'))
  } catch {
    throw new Error(`No Entra token at ${TEAMS_SSO_FILE}: run the teams-token setup project first`)
  }
  if (!parsed.token) throw new Error('teams-sso.json has no token')
  if (parsed.exp && parsed.exp * 1000 < Date.now() + 60_000) throw new Error('Cached Entra token expired: re-run the teams-token setup project')
  return parsed.token
}

/** Where the tab is served for a mode. Worker and node-edge load the deployed edge, local modes load Vite. */
export function tabUrlFor(mode: TeamsMode): string {
  if (mode === 'local-pat' || mode === 'local-oauth') return process.env.E2E_TAB_URL ?? 'http://localhost:5173/'
  if (mode === 'node-edge') return process.env.E2E_NODE_EDGE_URL ?? 'http://localhost:8080/'
  const host = (process.env.TAB_BASE_HOST ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!host) throw new Error('TAB_BASE_HOST is not set (set E2E_RUN to load apps/teams/.env.e2e.<run>)')
  return `https://${host}/`
}

export function teamsHost(mode: TeamsMode): HostAdapter {
  return {
    name: 'teams',
    mode,
    // local-pat has no per-user identity, so there is no per-user history.
    notApplicable: mode === 'local-pat' ? ['F9'] : [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      const url = await installFakeTeamsHost(page, {
        tabUrl: tabUrlFor(mode),
        entraToken: mode === 'local-pat' ? undefined : readEntraToken(),
      })
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      const ext = page.frameLocator('#tab')
      const composer = ext
        .getByTestId('lexical-composer-input')
        .or(ext.getByPlaceholder('Ask anything...'))
        .or(ext.getByLabel('Message'))
        .first()
      await expect(composer).toBeVisible({ timeout: 60_000 })
      return ext
    },
  }
}
