/** W1-W8: sap-action fences, edge ceiling ∩ author kinds, navigation auto-applies, writes and openUrl wait for Confirm. */
import { expect, test } from '@playwright/test'
import { harnessAsk, openHarness, type HarnessOptions } from './harness.js'
import { SALES_ORDER } from './fakeFlpPage.js'
import { actionMarkdown } from './sse.js'

const run = (action: Record<string, unknown>, extra: HarnessOptions = {}): HarnessOptions => ({ reply: actionMarkdown(action), ...extra })
const done = async (h: Awaited<ReturnType<typeof openHarness>>) =>
  expect(h.app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 15_000 })

test('W1 openApp auto-applies through the bridge', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openApp', semanticObject: 'Customer', launchAction: 'display', params: { Customer: '1000' } }))
  await harnessAsk(h.app, 'open the customer')
  await done(h)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ action: 'openApp', semanticObject: 'Customer', launchAction: 'display', params: { Customer: '1000' } })
})

test('W2 addNote waits for Confirm, then carries the current object', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addNote', text: 'Customer asked for a call back.' }))
  await harnessAsk(h.app, 'log a note')
  await done(h)
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText(`Add a note to SalesOrder ${SALES_ORDER}`)
  await page.waitForTimeout(500)
  expect(await h.actions()).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ action: 'addNote', text: 'Customer asked for a call back.', semanticObject: 'SalesOrder', key: SALES_ORDER })
  await expect(h.app.getByText('Did addNote.')).toBeVisible()
})

test('W3 a kind outside the edge ceiling is refused and never reaches the bridge', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addNote', text: 'x' }, { ceiling: { allowWriteback: true, writebackKinds: ['openApp'] } }))
  await harnessAsk(h.app, 'note it')
  await done(h)
  await expect(h.app.locator('.writeback-action-error').last()).toContainText('is not allowed')
  expect(await h.actions()).toHaveLength(0)
})

test('W4 updateField on a field outside the updatable list shows "Not applied"', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'updateField', field: 'SoldToParty', value: '2000' }))
  await harnessAsk(h.app, 'change the sold-to')
  await done(h)
  await expect(h.app.getByText(/Not applied: "SoldToParty" can't be changed here\. Updatable fields: PurchaseOrderByCustomer\./)).toBeVisible()
  expect(await h.actions()).toHaveLength(0)
})

test('W5 createDraft after Confirm links the parent object', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'createDraft', object: 'PurchaseRequisition', fields: { Material: 'M-01', Quantity: 5 } }))
  await harnessAsk(h.app, 'draft a requisition')
  await done(h)
  await h.app.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({
    action: 'createDraft', object: 'PurchaseRequisition', fields: { Material: 'M-01', Quantity: 5 }, parentObject: 'SalesOrder', parentKey: SALES_ORDER,
  })
})

test('W6 the actions preamble lists the kinds, updatable fields and creatable objects', async ({ page }) => {
  const h = await openHarness(page)
  await harnessAsk(h.app, 'what can you do here')
  await done(h)
  const body = JSON.stringify(h.runBodies().at(-1))
  expect(body).toContain('[SAP actions]')
  expect(body).toContain('sap-action')
  expect(body).toContain('Updatable fields: PurchaseOrderByCustomer')
  expect(body).toContain('Creatable objects: PurchaseRequisition')
})

test('W7 write-back off in the plugin: nothing executes and no actions hint is sent', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'setFilter', semanticObject: 'SalesOrder', filters: { SoldToParty: '1000' } }, { init: { settings: { allowWriteback: false, writebackKinds: [] } } }))
  await harnessAsk(h.app, 'show orders for this customer')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('[SAP actions]')
})

test('W8 an SAP-side refusal is surfaced', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openUrl', url: 'https://help.sap.com/' }, { actionErrors: { openUrl: 'This action is turned off on this system' } }))
  await harnessAsk(h.app, 'open the docs')
  await done(h)
  // openUrl waits for Confirm (a link off the host can carry data out), and the prompt shows the URL.
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText('https://help.sap.com/')
  expect(await h.actions()).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  await expect(h.app.getByText(/turned off on this system/)).toBeVisible()
})
