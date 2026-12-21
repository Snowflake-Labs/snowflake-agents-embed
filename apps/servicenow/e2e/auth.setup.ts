import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test as setup } from '@playwright/test'
import { authFile, instanceUrl, userCreds, type SnUser } from './load-env.js'

// /login.do as each test user (deploy-sn.sh --e2e-users creates them). Signs in fresh every run: a saved
// session idles out within about 30 minutes and an app install can end it, which would land the live
// specs on the login page. A PDI forces a password change on first login: set the users' passwords
// once in the browser, or let deploy-sn.sh create them with password_needs_reset=false. Never logs values.
for (const user of ['agent', 'employee', 'noaccess'] as SnUser[]) {
  setup(`servicenow login: ${user}`, async ({ page }) => {
    const file = authFile(user)
    const { name, password } = userCreds(user)
    await page.goto(`${instanceUrl()}/login.do`)
    await page.locator('#user_name').fill(name)
    await page.locator('#user_password').fill(password)
    await page.locator('#sysverb_login').click()
    await expect(page).not.toHaveURL(/login(_cpw)?\.do/, { timeout: 90_000 })
    mkdirSync(dirname(file), { recursive: true })
    await page.context().storageState({ path: file })
  })
}
