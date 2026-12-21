/**
 * Live FLP specs against the CAL S/4HANA system. They need SAP_BASE_URL and the SFA_E2E_* users from `.env.test`, and skip
 * otherwise. The shell plugin is loaded into the logged-in launchpad with Component.create, which is what the Shell-plugin
 * target mapping does for a user whose role has the catalog (a manual step; see docs/sap/sap-install.md).
 */
import { expect, test } from '@playwright/test'
import { base, client, creds, live, loadPlugin, login } from './helpers.js'


test.skip(!live, 'SAP_BASE_URL and the SFA_E2E_* users are not set')
test.use({ baseURL: base })

test('a user with the role gets the Snowflake header button and the panel frames the edge', async ({ page }) => {
  await login(page, 'AGT')
  expect(await loadPlugin(page)).toBe('ok')
  const button = page.locator('.ui5-shellbar-custom-item').first()
  await expect(button).toBeVisible({ timeout: 30_000 })
  await button.click()
  const panel = page.locator('.sfaPanel.sfaPanelOpen')
  await expect(panel).toBeVisible()
  await expect(panel.locator('iframe')).toHaveAttribute('src', /^https:\/\/[^/]+\/embed\/\?inst=/)
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toBeHidden()
})

test('a user without the role never sees the button', async ({ page }) => {
  test.skip(!creds('NOR').user, 'SFA_E2E_NOR is not set')
  await login(page, 'NOR')
  expect(await loadPlugin(page)).toBe('ok')
  await page.waitForTimeout(3_000)
  await expect(page.getByRole('button', { name: 'Snowflake Agents' })).toHaveCount(0)
})

test('the ICF service refuses a caller without the role, a missing header and a cross-site request', async ({ playwright }) => {
  const as = (who: 'AGT' | 'NOR') =>
    playwright.request.newContext({ baseURL: base, ignoreHTTPSErrors: true, httpCredentials: { username: creds(who).user ?? '', password: creds(who).password ?? '' } })
  const url = `/sap/bc/zsfagents/config?sap-client=${client}`
  const agt = await as('AGT')
  expect((await agt.get(url, { headers: { 'X-SfAgents': '1', 'Sec-Fetch-Site': 'same-origin' } })).status()).toBe(200)
  expect((await agt.get(url)).status()).toBe(403)
  expect((await agt.get(url, { headers: { 'X-SfAgents': '1', 'Sec-Fetch-Site': 'cross-site' } })).status()).toBe(403)
  if (creds('NOR').user) {
    const nor = await as('NOR')
    expect((await nor.get(url, { headers: { 'X-SfAgents': '1', 'Sec-Fetch-Site': 'same-origin' } })).status()).toBe(403)
  }
})

test('the object page section control frames the edge and answers its bridge for the object it is bound to', async ({ page }) => {
  await login(page, 'AGT')
  expect(await loadPlugin(page)).toBe('ok')
  const src = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const w = window as unknown as { sap: { ui: { require: (m: string[], ok: (c: new (s: object) => { placeAt: (id: string) => void }) => void, fail: (e: unknown) => void) => void } } }
        const host = document.createElement('div')
        host.id = 'sfaSectionHost'
        document.body.appendChild(host)
        w.sap.ui.require(
          ['zsfagents/ui/section/ChatSection'],
          (Section) => {
            new Section({ semanticObject: 'SalesOrder', key: '3974' }).placeAt('sfaSectionHost')
            const t = setInterval(() => {
              const f = document.querySelector('.sfaSectionFrame') as HTMLIFrameElement | null
              if (f?.src) { clearInterval(t); resolve(f.src) }
            }, 250)
            setTimeout(() => resolve('timeout'), 30_000)
          },
          (e) => resolve(`require failed: ${String(e)}`),
        )
      }),
  )
  expect(src).toMatch(/^https:\/\/[^/]+\/embed\/\?inst=/)
  const app = page.frameLocator('.sfaSectionFrame')
  await expect(app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()).toBeVisible({ timeout: 90_000 })
})
