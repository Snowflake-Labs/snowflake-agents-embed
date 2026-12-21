import { expect, test } from '@playwright/test'
import { AUTH_FILE } from './load-env.js'
import { TEAMS_URL, preferWebApp, visible } from './helpers/teams.js'

test.use({ storageState: AUTH_FILE })
test.setTimeout(240_000)

// Real Connector traffic: Teams web signs the message, so the container verifies a genuine Bot Framework JWT.
test('bot: a chat message gets a sign-in card or an agent answer', async ({ page }) => {
  const appId = process.env.TEAMS_APP_ID
  test.skip(!appId, 'TEAMS_APP_ID is not set (the run is not sideloaded)')
  await page.goto(`${TEAMS_URL}/_#/apps/${appId}/conversations`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  await preferWebApp(page)
  const box = page.getByRole('textbox', { name: /type a message/i }).first()
  expect(await visible(box, 60_000), 'the bot chat box did not appear').toBe(true)
  await box.fill('hello')
  await page.keyboard.press('Enter')
  const reply = page.getByText(/sign in|link your|connect your|snowflake/i).last()
  await expect(reply).toBeVisible({ timeout: 90_000 })
})
