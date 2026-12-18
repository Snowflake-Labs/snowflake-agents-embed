import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup } from '@playwright/test'
import { USER_STATE_FILE } from './load-env.js'
import { PBI_URL, signInMicrosoft } from './helpers/entra.js'

setup.setTimeout(240_000)

// Signs the Entra test user (ENTRA_TEST_*) in to app.powerbi.com for the docs capture.
setup('sign in to Power BI', async ({ page }) => {
  const ageMs = (() => { try { return Date.now() - statSync(USER_STATE_FILE).mtimeMs } catch { return Infinity } })()
  setup.skip(ageMs < 6 * 3_600_000 && process.env.E2E_FORCE_SIGNIN !== '1', 'storage state under 6h old')

  await page.goto(`${PBI_URL}/home`, { waitUntil: 'domcontentloaded' })
  await signInMicrosoft(page)
  await page.waitForURL(/app\.powerbi\.com/, { timeout: 90_000 })
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
  mkdirSync(dirname(USER_STATE_FILE), { recursive: true })
  await page.context().storageState({ path: USER_STATE_FILE })
})
