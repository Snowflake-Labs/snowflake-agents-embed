import { expect, test } from '@playwright/test'
import { installFakeTeamsHost, unhandledTeamsCalls } from '../../../e2e/shared/teams-fake-host.js'

// H0: no secrets, no Snowflake. Proves the fake Teams host satisfies teams-js and the tab boots in it.
test('H0 fake Teams host boots the tab and the token exchange runs', async ({ page }) => {
  let exchanged = 0
  await page.route('**/api/token/exchange', (route) => {
    exchanged++
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ snowflakeToken: 'h0', expiresIn: 600 }) })
  })
  await page.route((u) => u.pathname.startsWith('/api/') && u.pathname !== '/api/token/exchange', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  )
  const url = await installFakeTeamsHost(page, { tabUrl: process.env.E2E_TAB_URL ?? 'http://localhost:5173/' })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const tab = page.frameLocator('#tab')
  await expect(tab.locator('body')).not.toContainText('Could not connect to Microsoft Teams', { timeout: 20_000 })
  await expect.poll(() => exchanged, { timeout: 20_000 }).toBeGreaterThan(0)
  expect(await unhandledTeamsCalls(page)).toEqual([])
})
