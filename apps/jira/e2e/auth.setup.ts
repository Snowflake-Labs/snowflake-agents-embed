import { expect, test as setup } from '@playwright/test'
import { skipOrFail } from './helpers/gate.js'
import { assertSafeSite } from './helpers/site.js'
import { SAVE_SESSION_HINT, hasJsmSite, liveSkipReason, siteUrl, type SiteScope } from './load-env.js'

// The live UI projects reuse a saved Atlassian session (save-session.sh: the e2e account signs in once, with 2FA).
// This only checks the session is still alive on each e2e site and skips with the fix when it is not, so a run
// without one stays green. JIRA_E2E_REQUIRE=1 fails instead, so an expired session cannot pass a scheduled run.
setup.setTimeout(180_000)

setup('saved Jira session is valid', async ({ page }) => {
  skipOrFail(liveSkipReason())
  const scopes: SiteScope[] = hasJsmSite() ? ['software', 'jsm'] : ['software']
  for (const scope of scopes) {
    assertSafeSite(scope)
    const site = siteUrl(scope)
    await page.goto(`${site}/jira/your-work`, { waitUntil: 'domcontentloaded' })
    const signedOut = await page.waitForURL(/id\.atlassian\.com\/login/, { timeout: 15_000 }).then(() => true, () => false)
    skipOrFail(signedOut ? `Jira session expired on ${new URL(site).host}: ${SAVE_SESSION_HINT}` : undefined)
    await expect(page).toHaveURL(new RegExp(`^${site.replace(/\./g, '\\.')}/`), { timeout: 60_000 })
  }
})
