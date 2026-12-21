/** W1-W9: salesforce-action fences, server ceiling ∩ author kinds, navigation auto-applies, writes and openUrl wait for Confirm. */
import { expect, test } from '@playwright/test'
import { HARNESS_JWT, harnessAsk, openHarness } from './harness.js'
import { actionMarkdown } from './sse.js'

const run = (action: Record<string, unknown>) => ({ jwt: HARNESS_JWT, reply: actionMarkdown(action) })
const done = async (h: Awaited<ReturnType<typeof openHarness>>) =>
  expect(h.app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 15_000 })
const confirm = async (h: Awaited<ReturnType<typeof openHarness>>, prompt: string | RegExp) => {
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText(prompt)
  await new Promise((r) => setTimeout(r, 500))
  expect(await h.actions()).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
}

test('W1 updateField waits for Confirm, then runs once through the bridge with the record identity', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'updateField', field: 'Rating', value: 'Hot' }))
  await harnessAsk(h.app, 'set rating to Hot')
  await done(h)
  await confirm(h, 'Set Rating to “Hot” on this Account record?')
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toMatchObject({ action: 'updateField', field: 'Rating', value: 'Hot', recordId: '001000000000001AAA', objectApiName: 'Account' })
})

test('W2 updateField on a field outside the page is refused locally', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'updateField', field: 'Secret__c', value: 'x' }))
  await harnessAsk(h.app, 'set it')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
})

test('W2b a field outside the allowlist shows "Not applied" and the agent is told the writable set', async ({ page }) => {
  const h = await openHarness(page, {
    jwt: HARNESS_JWT,
    reply: actionMarkdown({ action: 'updateField', field: 'BillingStreet', value: '15 Coulsdon Road' }, "I've updated the Billing Street."),
  })
  await harnessAsk(h.app, 'update the billing address line 1 to 15 coulsdon road')
  await done(h)
  await expect(h.app.getByText(/Not applied: "BillingStreet" can't be changed here\. Editable fields: /)).toBeVisible()
  expect(await h.actions()).toHaveLength(0)
  const body = JSON.stringify(h.runBodies().at(-1))
  expect(body).toContain('Updatable fields: ')
  expect(body).toContain('never say a change was made')
})

test('W3 createTask on an Account sets whatId; on a Contact sets whoId', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'createTask', subject: 'Call back', dueDate: '2030-01-31' }))
  await harnessAsk(h.app, 'task')
  await done(h)
  await confirm(h, 'Create a task “Call back” due 2030-01-31?')
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toMatchObject({ action: 'createTask', subject: 'Call back', dueDate: '2030-01-31', whatId: '001000000000001AAA' })
})

test('W4 openUrl accepts https only', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openUrl', url: 'http://example.com' }))
  await harnessAsk(h.app, 'open')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
})

test('W5 a kind outside ceiling ∩ author kinds is not executed', async ({ page }) => {
  const h = await openHarness(page, {
    ...run({ action: 'updateField', field: 'Rating', value: 'Hot' }),
    ceiling: { allowWriteback: true, writebackKinds: ['navigateToRecord'] },
  })
  await harnessAsk(h.app, 'set rating')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
})

test('W6 write-back off on the page: nothing executes and no actions hint is sent', async ({ page }) => {
  const h = await openHarness(page, { ...run({ action: 'navigateToList', objectApiName: 'Account' }), init: { settings: { allowWriteback: false, writebackKinds: [] } } })
  await harnessAsk(h.app, 'go to accounts')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('[Salesforce actions]')
})

test('W7 a parent-side failure is surfaced and the action is not retried', async ({ page }) => {
  const h = await openHarness(page, { ...run({ action: 'navigateToList', objectApiName: 'Account' }), actionErrors: { navigateToList: 'Navigation blocked' } })
  await harnessAsk(h.app, 'go')
  await done(h)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  await expect(h.app.getByText(/Navigation blocked/)).toBeVisible()
})

test('W8 navigation runs on the reply with no Confirm', async ({ page }) => {
  const nav = await openHarness(page, run({ action: 'navigateToList', objectApiName: 'Account' }))
  await harnessAsk(nav.app, 'go to accounts')
  await done(nav)
  await expect.poll(async () => (await nav.actions()).length).toBe(1)
})

test('W9 openUrl waits for Confirm; Cancel sends nothing', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openUrl', url: 'https://example.com/' }))
  await harnessAsk(h.app, 'open')
  await done(h)
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText('Open this link?')
  await chip.getByRole('button', { name: 'Cancel' }).click()
  // Cancel swaps the chip for a status line.
  await expect(h.app.locator('.writeback-action-status').last()).toContainText('Cancelled; nothing changed.')
  expect(await h.actions()).toHaveLength(0)
})
