import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { gotoHarness, harnessAsk, harnessComposer, installHarness, type HarnessOptions } from './harness/harness.js'
import { actionMarkdown } from './harness/sse.js'
import { base, live, loadPlugin, login } from './live/helpers.js'

// Regenerates docs/sap/images/sap-*.png. Run notes: apps/sap/e2e/README.md "Docs capture". Review every image before committing.
const OUT = resolve(process.cwd(), 'docs/sap/images')
mkdirSync(OUT, { recursive: true })
const shot = (name: string) => resolve(OUT, `${name}.png`)

const errorShot = (page: Page, name: string) => page.screenshot({ path: shot(name), clip: { x: 0, y: 0, width: 520, height: 420 } })

// install + goto, not openHarness: an error state never reaches the signed-in composer openHarness waits for.
async function harness(page: Page, opts: HarnessOptions) {
  const h = await installHarness(page, opts)
  await gotoHarness(page)
  return h.app
}

test.describe('error states @errors', () => {
  test('sign-in refused by Snowflake (session 401)', async ({ page }) => {
    const app = await harness(page, { sessionStatus: 401 })
    await expect(app.getByText(/did not accept your SAP sign-in/i)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'sap-error-sign-in')
  })

  test('SAP system not on the edge allowlist (session 403)', async ({ page }) => {
    const app = await harness(page, { sessionStatus: 403 })
    await expect(app.getByText(/refused this (SAP )?system/i)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'sap-error-system-refused')
  })

  test('ABAP service could not sign a token', async ({ page }) => {
    const app = await harness(page, { jwt: null })
    await expect(app.getByText(/could not create a sign-in token/i)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'sap-error-jwt')
  })

  test('write-back kind outside the ceiling', async ({ page }) => {
    const app = await harness(page, {
      reply: actionMarkdown({ action: 'addNote', text: 'Customer asked for a call back.' }, 'I added the note.'),
      ceiling: { allowWriteback: true, writebackKinds: ['openApp'] },
    })
    await expect(harnessComposer(app)).toBeVisible({ timeout: 20_000 })
    await harnessAsk(app, 'Add a note to this order')
    await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 20_000 })
    await expect(app.getByText(/not allowed/i).first()).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1000)
    await errorShot(page, 'sap-error-writeback-denied')
  })
})

// The product shots are the chat inside the launchpad of the CAL system. The shell avatar is hidden: it carries the test user's name.
const HIDE_IDENTITY = `#userActionsMenuHeaderButton, .sapUshellShellHeadItm[id*="userAction"], ui5-avatar { visibility: hidden !important; }`

async function openLaunchpad(page: Page, hash = '') {
  await login(page, 'AGT')
  // Registered through the catalog and role; load it by hand only where the role was not assigned yet.
  const registered = await page.locator('.ui5-shellbar-custom-item').first().waitFor({ timeout: 30_000 }).then(() => true, () => false)
  if (!registered) await loadPlugin(page)
  if (hash) await page.evaluate((h) => { window.location.hash = h }, hash)
  await page.addStyleTag({ content: HIDE_IDENTITY })
  await expect(page.locator('.ui5-shellbar-custom-item').first()).toBeVisible({ timeout: 40_000 })
}

async function ask(page: Page, text: string): Promise<FrameLocator> {
  const app = page.frameLocator('.sfaPanel iframe')
  const composer = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await expect(composer).toBeVisible({ timeout: 90_000 })
  // The composer renders before the agent list and sample questions have loaded; text typed earlier is wiped when they arrive.
  await expect(app.getByText('SAP_S4_ANALYST').first()).toBeVisible({ timeout: 90_000 })
  await expect(app.getByText(/net P&L amount/).first()).toBeVisible({ timeout: 90_000 })
  await composer.click()
  await composer.pressSequentially(text, { delay: 10 })
  const send = app.getByRole('button', { name: 'Send', exact: true })
  await expect(send).toBeEnabled({ timeout: 60_000 })
  await send.click()
  await expect(app.locator('.turn-user').last()).toBeVisible({ timeout: 30_000 })
  await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 300_000 })
  return app
}

test.describe('launchpad @live', () => {
  test.skip(!live, 'SAP_BASE_URL and the SFA_E2E_* users are not set')
  test.use({ baseURL: base })

  test('the header button and the empty panel', async ({ page }) => {
    await openLaunchpad(page)
    await page.waitForTimeout(1500)
    await page.locator('.ui5-shellbar-custom-item').first().click()
    await expect(page.frameLocator('.sfaPanel iframe').getByPlaceholder('Ask anything...').first()).toBeVisible({ timeout: 90_000 })
    await page.waitForTimeout(1500)
    await page.screenshot({ path: shot('sap-flp-panel') })
  })

  test('the agent answers from the sales order in view', async ({ page }) => {
    await openLaunchpad(page, '#SalesOrder-display?SalesOrder=0000003974')
    // SAP GUI for HTML renders the order in a frame of its own; the panel resets if it opens before the order has loaded.
    await page.waitForTimeout(25_000)
    await page.locator('.ui5-shellbar-custom-item').first().click()
    const app = await ask(page, 'What is the status of this order and who is the customer? Answer in two short sentences.')
    await expect(app.locator('.turn-assistant').last()).toContainText(/\w{3}/)
    await page.screenshot({ path: shot('sap-flp-context') })
  })

  test('write-back: the Confirm chip and the applied state', async ({ page }) => {
    test.skip(process.env.SAP_E2E_CAPTURE_WRITEBACK !== '1', 'set SAP_E2E_CAPTURE_WRITEBACK=1: this writes a test note to a sales order')
    await openLaunchpad(page, '#SalesOrder-display?SalesOrder=0000003974')
    await page.waitForTimeout(25_000)
    await page.locator('.ui5-shellbar-custom-item').first().click()
    const app = await ask(page, 'Add the note "Reviewed with the customer on the docs capture run." to this sales order.')
    const chip = app.locator('.writeback-action-chip').last()
    await expect(chip).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: shot('sap-writeback-confirm') })
    await chip.getByRole('button', { name: 'Confirm' }).click()
    await expect(app.getByText(/Did addNote|added|applied/i).first()).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(1500)
    await page.screenshot({ path: shot('sap-writeback-applied') })
  })

  test('a chart answer', async ({ page }) => {
    await openLaunchpad(page)
    await page.locator('.ui5-shellbar-custom-item').first().click()
    const app = await ask(page, 'Chart the net sales value of the five largest order types in USD as a bar chart.')
    const chart = app.locator('.chart-artifact').first()
    await expect(chart.locator('svg, canvas').first()).toBeVisible({ timeout: 60_000 })
    await chart.scrollIntoViewIfNeeded()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: shot('sap-flp-chart') })
  })
})
