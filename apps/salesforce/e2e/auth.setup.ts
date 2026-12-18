import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test as setup } from '@playwright/test'
import { SF_AUTH_FILE } from './load-env.js'

// Reuses a saved session. Otherwise signs in with SF_FRONTDOOR_URL (a one-time `sf org open --url-only` link) or
// SF_LOGIN_URL / SF_USERNAME / SF_PASSWORD. Never logs values.
setup('salesforce login', async ({ page }) => {
  if (existsSync(SF_AUTH_FILE)) return
  const { SF_FRONTDOOR_URL, SF_LOGIN_URL, SF_USERNAME, SF_PASSWORD } = process.env
  if (SF_FRONTDOOR_URL) {
    await page.goto(SF_FRONTDOOR_URL)
  } else {
    if (!SF_LOGIN_URL || !SF_USERNAME || !SF_PASSWORD) throw new Error('Set SF_FRONTDOOR_URL, or SF_LOGIN_URL, SF_USERNAME and SF_PASSWORD (or save a session at e2e/.auth/user.json)')
    await page.goto(SF_LOGIN_URL)
    await page.locator('#username').fill(SF_USERNAME)
    const password = page.locator('#password')
    if (!(await password.isVisible().catch(() => false))) await page.locator('#Login').click()
    await password.fill(SF_PASSWORD)
    await page.locator('#Login').click()
  }
  await expect(page).toHaveURL(/lightning\.force\.com|my\.salesforce\.com/, { timeout: 90_000 })
  mkdirSync(dirname(SF_AUTH_FILE), { recursive: true })
  await page.context().storageState({ path: SF_AUTH_FILE })
})
