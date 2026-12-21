import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test as setup } from '@playwright/test'
import { SF_AUTH_FILE } from './load-env.js'

const RENEW = 'set SF_FRONTDOOR_URL="$(sf org open --url-only --target-org <alias> --json | jq -r .result.url)" and re-run'

// Signs in with SF_FRONTDOOR_URL (a one-time `sf org open --url-only` link) or SF_LOGIN_URL / SF_USERNAME / SF_PASSWORD
// when set, and saves the session. Otherwise reuses the saved session after checking it still opens Lightning, so an
// expired one fails here with the fix instead of as a login page in every live spec. Never logs values.
setup('salesforce login', async ({ page, browser }) => {
  const { SF_FRONTDOOR_URL, SF_LOGIN_URL, SF_USERNAME, SF_PASSWORD } = process.env
  if (existsSync(SF_AUTH_FILE) && !SF_FRONTDOOR_URL && !SF_PASSWORD) {
    const state = JSON.parse(readFileSync(SF_AUTH_FILE, 'utf8')) as { cookies?: { domain: string }[] }
    // The org's own host: Lightning, or My Domain (which redirects to Lightning while the session is valid).
    const domains = state.cookies?.map((c) => c.domain.replace(/^\./, '')) ?? []
    const host = domains.find((d) => d.endsWith('.lightning.force.com')) ?? domains.find((d) => d.endsWith('.my.salesforce.com'))
    if (!host) throw new Error(`the saved session at e2e/.auth/user.json has no org cookie: ${RENEW}`)
    const ctx = await browser.newContext({ storageState: SF_AUTH_FILE })
    try {
      const check = await ctx.newPage()
      await check.goto(`https://${host}/lightning/page/home`, { waitUntil: 'domcontentloaded' })
      await check.waitForURL(/\/lightning\/|login\.salesforce\.com|\/secur\/|[?&]startURL=/, { timeout: 60_000 }).catch(() => {})
      const expired = !/\/lightning\//.test(check.url()) || (await check.locator('#username').isVisible().catch(() => false))
      if (expired) throw new Error(`the saved Salesforce session has expired: ${RENEW}`)
    } finally {
      await ctx.close()
    }
    return
  }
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
  // A frontdoor link can land on Setup (my.salesforce-setup.com); open Lightning so its cookies are saved too.
  await expect(page).toHaveURL(/lightning\.force\.com|my\.salesforce\.com|my\.salesforce-setup\.com/, { timeout: 90_000 })
  if (!/lightning\.force\.com\/lightning\//.test(page.url())) {
    await page.goto(new URL('/lightning/page/home', page.url()).toString(), { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(/lightning\.force\.com\/lightning\//, { timeout: 90_000 })
  }
  mkdirSync(dirname(SF_AUTH_FILE), { recursive: true })
  await page.context().storageState({ path: SF_AUTH_FILE })
})
