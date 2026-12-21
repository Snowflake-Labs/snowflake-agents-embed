/** W1-W8: servicenow-action fences, server ceiling ∩ author kinds, navigation auto-applies, writes and openUrl wait for Confirm. */
import { expect, test } from '@playwright/test'
import { harnessAsk, openHarness, type HarnessOptions } from './harness.js'
import { INCIDENT_SYS_ID } from './fakeBridgePage.js'
import { actionMarkdown } from './sse.js'

const OTHER = 'fedcba9876543210fedcba9876543210'
const run = (action: Record<string, unknown>, extra: HarnessOptions = {}): HarnessOptions => ({ reply: actionMarkdown(action), ...extra })
const done = async (h: Awaited<ReturnType<typeof openHarness>>) =>
  expect(h.app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 15_000 })

test('W1 openRecord auto-applies through the bridge', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openRecord', table: 'problem', sysId: OTHER }))
  await harnessAsk(h.app, 'open the related problem')
  await done(h)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ action: 'openRecord', table: 'problem', sysId: OTHER })
})

test('W2 addWorkNote waits for Confirm, then carries the current record', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addWorkNote', text: 'Restarted the mail relay.' }))
  await harnessAsk(h.app, 'log a work note')
  await done(h)
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText('Add a work note to INC0010001:')
  await expect(chip).toContainText('Restarted the mail relay.')
  await page.waitForTimeout(500)
  expect(await h.actions()).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ action: 'addWorkNote', text: 'Restarted the mail relay.', table: 'incident', sysId: INCIDENT_SYS_ID })
  await expect(h.app.getByText('Did addWorkNote.')).toBeVisible()
})

test('W3 a kind outside the edge ceiling is refused and never reaches the bridge', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addWorkNote', text: 'x' }, { ceiling: { allowWriteback: true, writebackKinds: ['openRecord'] } }))
  await harnessAsk(h.app, 'note it')
  await done(h)
  await expect(h.app.locator('.writeback-action-error').last()).toContainText('is not allowed')
  expect(await h.actions()).toHaveLength(0)
})

test('W4 updateField on a field outside the updatable list shows "Not applied"', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'updateField', field: 'state', value: '7' }))
  await harnessAsk(h.app, 'close it')
  await done(h)
  await expect(h.app.getByText(/Not applied: "state" can't be changed here\. Updatable fields: priority\./)).toBeVisible()
  expect(await h.actions()).toHaveLength(0)
})

test('W5 createRecord after Confirm links the parent record', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'createRecord', table: 'incident_task', fields: { short_description: 'Check relay logs' } }))
  await harnessAsk(h.app, 'create a task')
  await done(h)
  await h.app.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({
    action: 'createRecord', table: 'incident_task', fields: { short_description: 'Check relay logs' }, parentTable: 'incident', parentSysId: INCIDENT_SYS_ID,
  })
})

test('W6 the actions preamble lists the kinds, updatable fields and creatable tables', async ({ page }) => {
  const h = await openHarness(page)
  await harnessAsk(h.app, 'what can you do here')
  await done(h)
  const body = JSON.stringify(h.runBodies().at(-1))
  expect(body).toContain('[ServiceNow actions]')
  expect(body).toContain('servicenow-action')
  expect(body).toContain('Updatable fields: priority')
  expect(body).toContain('Creatable tables: incident_task')
})

test('W7 write-back off on the page: nothing executes and no actions hint is sent', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openList', table: 'incident' }, { init: { settings: { allowWriteback: false, writebackKinds: [] } } }))
  await harnessAsk(h.app, 'show open incidents')
  await done(h)
  expect(await h.actions()).toHaveLength(0)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('[ServiceNow actions]')
})

test('W8 an instance-side refusal is surfaced', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openUrl', url: 'https://status.example.com/' }, { actionErrors: { openUrl: 'This action is turned off on this instance' } }))
  await harnessAsk(h.app, 'open the status page')
  await done(h)
  // openUrl waits for Confirm (a link off the host can carry data out), and the prompt shows the URL.
  const chip = h.app.locator('.writeback-action-chip').last()
  await expect(chip).toContainText('https://status.example.com/')
  expect(await h.actions()).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  await expect(h.app.getByText(/turned off on this instance/)).toBeVisible()
})
