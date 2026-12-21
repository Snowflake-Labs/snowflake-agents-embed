import { test as setup } from '@playwright/test'
import { SAVE_SESSION_HINT, liveSkipReason, workbookUrl } from './load-env.js'
import { sessionExpired } from './helpers/extension.js'

// There is no Sigma test user and no API credentials: the live projects reuse a developer's saved
// SSO session. This setup only checks that the session is still alive and skips with the fix when it
// is not, so a PR run without a session stays green. SIGMA_E2E_REQUIRE_SESSION=1 (the live workflow)
// fails instead, so an expired session cannot pass a scheduled run silently.
setup.setTimeout(120_000)

const required = process.env.SIGMA_E2E_REQUIRE_SESSION === '1'
const CI_HINT = 'refresh SIGMA_STORAGE_STATE via apps/sigma/e2e/save-session.sh'

function skipOrFail(condition: boolean, reason: string): void {
  if (!condition) return
  if (required) throw new Error(`${reason} (${CI_HINT})`)
  setup.skip(true, reason)
}

setup('saved Sigma session is valid', async ({ page }) => {
  const missing = liveSkipReason()
  skipOrFail(Boolean(missing), missing ?? '')
  await page.goto(workbookUrl(), { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
  skipOrFail(await sessionExpired(page), `Sigma session expired: ${SAVE_SESSION_HINT}`)
})
