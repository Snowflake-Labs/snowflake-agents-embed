import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup } from '@playwright/test'
import { AUTH_FILE, edgeHost, loadRepoEnv } from './load-env.js'
import { openTab } from './helpers/teams.js'
import { TEAMS_SSO_FILE } from '../../../e2e/shared/hosts/teams.js'

loadRepoEnv()
setup.setTimeout(240_000)

function expOf(jwt: string): number {
  try {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')).exp ?? 0
  } catch {
    return 0
  }
}

// Harvests a real Entra SSO token once, from the tab's own /token/exchange request in the real Teams
// web client. The feature specs then replay it through the fake Teams host. The token is never logged.
setup('harvest Entra SSO token from the Teams web client', async ({ browser }) => {
  let cachedExp = 0
  try {
    cachedExp = (JSON.parse(readFileSync(TEAMS_SSO_FILE, 'utf8')) as { exp?: number }).exp ?? 0
  } catch {
    /* no cache */
  }
  // Outside the try: skip() throws to stop the test, and a catch would swallow it (the test then "passes unexpectedly").
  setup.skip(cachedExp * 1000 > Date.now() + 15 * 60_000, 'cached Entra token has >15 min left')
  const ctx = await browser.newContext({ storageState: AUTH_FILE, ignoreHTTPSErrors: true })
  const page = await ctx.newPage()
  let token = ''
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().includes('/token/exchange')) return
    try {
      const t = (JSON.parse(req.postData() ?? '{}') as { entraToken?: string }).entraToken
      if (t) token = t
    } catch {
      /* not JSON */
    }
  })
  const appId = process.env.TEAMS_APP_ID ?? ''
  if (!appId) throw new Error('TEAMS_APP_ID is required to open the sideloaded tab')
  await openTab(page, appId, edgeHost())
  const deadline = Date.now() + 60_000
  while (!token && Date.now() < deadline) await page.waitForTimeout(500)
  // Keep any MFA step-up openTab answered, so the next run does not hit it again.
  if (token) await ctx.storageState({ path: AUTH_FILE })
  await ctx.close()
  if (!token) throw new Error('no /token/exchange request seen: the tab did not authenticate')
  mkdirSync(dirname(TEAMS_SSO_FILE), { recursive: true })
  writeFileSync(TEAMS_SSO_FILE, JSON.stringify({ token, exp: expOf(token) }), { mode: 0o600 })
})
