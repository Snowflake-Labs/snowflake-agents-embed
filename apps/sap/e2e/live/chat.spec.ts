/**
 * Live chat through the real edge, SPCS service and Cortex agent: the FLP plugin opens the panel, the SPA gets an ABAP-signed
 * JWT over the bridge, the edge re-issues it for Snowflake, and the agent answers using the sales order in view.
 * Needs the edge deployed (cfg EDGE_ORIGIN set), SAP_USER_MAP for SFA_E2E_AGT and the agent grants; skips without SFA_E2E_* creds.
 */
import { expect, test } from '@playwright/test'
import { base, live, loadPlugin, login } from './helpers.js'

test.skip(!live, 'SAP_BASE_URL and the SFA_E2E_* users are not set')
test.use({ baseURL: base })

test('the agent answers in the panel through the real edge', async ({ page }) => {
  test.setTimeout(420_000)
  await login(page, 'AGT')
  expect(await loadPlugin(page)).toBe('ok')
  await page.locator('.ui5-shellbar-custom-item').first().click()
  const app = page.frameLocator('.sfaPanel iframe')
  const composer = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).or(app.getByLabel('Message')).first()
  await expect(composer).toBeVisible({ timeout: 90_000 })
  await composer.click()
  await composer.pressSequentially('How many sales orders are there in total? Answer in one short sentence.', { delay: 15 })
  const send = app.getByRole('button', { name: 'Send', exact: true })
  await expect(send).toBeEnabled({ timeout: 60_000 })
  await send.click()
  await expect(app.locator('.turn-user').last()).toBeVisible({ timeout: 30_000 })
  const reply = app.locator('.turn-assistant').last()
  await expect(reply).toContainText(/\d/, { timeout: 240_000 })
  await page.screenshot({ path: 'apps/sap/e2e/results/live-chat.png' })
})
