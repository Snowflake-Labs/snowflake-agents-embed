/**
 * W1-W16, P1-P2: powerbi-action fences on the production bundle (packages/powerbi/src/powerbi/writeback.ts with chat-core's
 * ActionChip). applyFilter, clearFilter, selectMarks and changeParameter auto-run once in an answer streamed live (at most
 * three per answer) and never from history; openUrl always waits for Confirm and is https only; the admin ceiling ∩ the
 * author's format-pane settings gates every kind. The fake host records each applyJsonFilter, select and launchUrl call.
 */
import { expect, test, type Page } from '@playwright/test'
import { actionMarkdown } from '../helpers/agentMock.js'
import { THREAD_ID, actionUi, ask, openHarness, waitDone, type Harness, type HarnessOptions } from './harness.js'

const BASIC = 'http://powerbi.com/product/schema#basic'
const ADVANCED = 'http://powerbi.com/product/schema#advanced'
const REGION = { table: 'Sales', column: 'Region' }
const fence = (action: Record<string, unknown>) => `\`\`\`powerbi-action\n${JSON.stringify(action)}\n\`\`\``

async function answer(page: Page, reply: string, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await openHarness(page, { reply, ...opts })
  await ask(h.app, 'please do it')
  await waitDone(h.app)
  return h
}

const filters = async (h: Harness) => (await h.hostCalls('applyJsonFilter')).map((c) => c.args)

test('W1 applyFilter auto-runs once in a live answer and later updates do not re-run it', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'applyFilter', field: 'region', values: ['west'] }))
  await expect(actionUi(h.app)).toHaveText('Filtered Region to West.')
  expect(await filters(h)).toEqual([[[{ $schema: BASIC, target: REGION, operator: 'In', values: ['West'], filterType: 1 }], 'general', 'filter', 0]])
  await h.update({ viewport: { width: 600, height: 800 } })
  await page.waitForTimeout(500)
  expect(await filters(h)).toHaveLength(1)
})

test('W2 changeParameter auto-runs and keeps the filter this visual already applied', async ({ page }) => {
  const h = await answer(page, [
    'Two changes.',
    fence({ action: 'applyFilter', field: 'Region', values: ['East'] }),
    fence({ action: 'changeParameter', parameter: 'Growth Rate', value: '0.07' }),
  ].join('\n\n'))
  await expect(h.app.getByText('Set Growth Rate to 0.07.')).toBeVisible()
  await expect.poll(async () => (await filters(h)).length).toBe(2)
  const last = (await filters(h)).at(-1)!
  expect((last[0] as Array<{ target: unknown; values: unknown[] }>).map((f) => [f.target, f.values])).toEqual([
    [REGION, ['East']],
    [{ table: 'Growth', column: 'Growth Rate' }, [0.07]],
  ])
})

test('W3 clearFilter auto-runs and removes the visual filter', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'clearFilter', field: 'Region' }))
  await expect(actionUi(h.app)).toHaveText('Cleared the Region filter.')
  expect(await filters(h)).toEqual([[null, 'general', 'filter', 1]])
})

test('W4 selectMarks auto-runs and selects the matching rows through the selection manager', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'selectMarks', field: 'Region', values: ['West'] }))
  await expect(actionUi(h.app)).toHaveText('Selected 2 marks in Region.')
  expect((await h.hostCalls('select')).map((c) => c.args)).toEqual([[[{ row: 0 }, { row: 2 }], false]])
})

test('W5 applyFilter with a date range builds an advanced filter', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'applyFilter', field: 'Order Date', range: { min: '2021-02-01' } }))
  await expect(actionUi(h.app)).toHaveText('Filtered Order Date from 2021-02-01.')
  expect(await filters(h)).toEqual([[[{
    $schema: ADVANCED, target: { table: 'Sales', column: 'Order Date' }, logicalOperator: 'And',
    conditions: [{ operator: 'GreaterThanOrEqual', value: '2021-02-01T00:00:00.000Z' }], filterType: 0,
  }], 'general', 'filter', 0]])
})

test('W6 at most three fences auto-run per answer; the fourth waits for Confirm', async ({ page }) => {
  const h = await answer(page, [
    fence({ action: 'applyFilter', field: 'Region', values: ['West'] }),
    fence({ action: 'selectMarks', field: 'Region', values: ['East'] }),
    fence({ action: 'clearFilter', field: 'Region' }),
    fence({ action: 'applyFilter', field: 'Region', values: ['East'] }),
  ].join('\n\n'))
  await expect(h.app.getByText('Cleared the Region filter.')).toBeVisible()
  const chip = h.app.locator('.writeback-action-chip')
  await expect(chip).toHaveCount(1)
  await page.waitForTimeout(500)
  expect(await filters(h)).toHaveLength(2)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect(h.app.getByText('Filtered Region to East.')).toBeVisible()
  expect(await filters(h)).toHaveLength(3)
})

test('W7 openUrl (https) in a live answer waits for Confirm, then calls launchUrl once', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'openUrl', url: 'https://example.com/report' }))
  const chip = actionUi(h.app)
  await expect(chip).toHaveClass(/writeback-action-chip/)
  await expect(chip).toContainText('Apply openUrl?')
  await page.waitForTimeout(500)
  expect(await h.hostCalls('launchUrl')).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect(actionUi(h.app)).toHaveText('Opened example.com.')
  expect((await h.hostCalls('launchUrl')).map((c) => c.args)).toEqual([['https://example.com/report']])
})

for (const url of ['javascript:alert(1)', 'http://example.com/report']) {
  test(`W8 openUrl with a non-https URL (${url.split(':')[0]}:) is refused after Confirm and never launched`, async ({ page }) => {
    const h = await answer(page, actionMarkdown({ action: 'openUrl', url }))
    await actionUi(h.app).getByRole('button', { name: 'Confirm' }).click()
    await expect(actionUi(h.app)).toHaveText('Only https links can be opened.')
    expect(await h.hostCalls('launchUrl')).toHaveLength(0)
  })
}

test('W9 openUrl on a phone-sized visual is refused', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'openUrl', url: 'https://example.com/' }), { host: { viewport: { width: 400, height: 700 } } })
  await actionUi(h.app).getByRole('button', { name: 'Confirm' }).click()
  await expect(actionUi(h.app)).toHaveText('Opening links is not available in this host.')
  expect(await h.hostCalls('launchUrl')).toHaveLength(0)
})

test('W10 Cancel leaves the report untouched', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'openUrl', url: 'https://example.com/' }))
  await actionUi(h.app).getByRole('button', { name: 'Cancel' }).click()
  await expect(h.app.locator('.writeback-action-chip')).toHaveCount(0)
  expect(await h.hostCalls('launchUrl')).toHaveLength(0)
})

test('W11 a fence replayed from history never auto-runs; Confirm runs it once', async ({ page }) => {
  const md = actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['West'] })
  const messages = {
    [THREAD_ID]: [
      { message_id: 1, role: 'user', created_on: Date.now() - 60_000, message_payload: { content: [{ type: 'text', text: 'filter to West' }] } },
      { message_id: 2, role: 'assistant', created_on: Date.now() - 59_000, message_payload: { content: [{ type: 'text', text: md }] } },
    ],
  }
  // The saved thread id comes back with the report (a bookmark or a reload), so the visual reopens it from history.
  const h = await openHarness(page, { objects: { state: { threadId: THREAD_ID } }, threadMessages: messages })
  const chip = h.app.locator('.turn-assistant').last().locator('.writeback-action-chip')
  await expect(chip).toBeVisible()
  await page.waitForTimeout(500)
  expect(await filters(h)).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect(h.app.getByText('Filtered Region to West.')).toBeVisible()
  expect(await filters(h)).toHaveLength(1)
})

test('W12 the author "prompt before applying" setting makes report changes wait for Confirm', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['West'] }), { objects: { writeback: { promptApplyFilter: true } } })
  const chip = actionUi(h.app)
  await expect(chip).toHaveClass(/writeback-action-chip/)
  await page.waitForTimeout(500)
  expect(await filters(h)).toHaveLength(0)
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect(actionUi(h.app)).toHaveText('Filtered Region to West.')
})

test('W13 write-back off in the admin ceiling refuses every kind', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['West'] }), { ceiling: { allowWriteback: false, writebackKinds: [] } })
  await expect(actionUi(h.app)).toHaveText('Write-back is disabled by the admin ceiling.')
  expect(await filters(h)).toHaveLength(0)
})

test('W14 a kind outside the ceiling list is refused while an allowed kind still runs', async ({ page }) => {
  const h = await answer(page, [
    fence({ action: 'changeParameter', parameter: 'Growth Rate', value: '0.07' }),
    fence({ action: 'applyFilter', field: 'Region', values: ['West'] }),
  ].join('\n\n'), { ceiling: { writebackKinds: ['applyFilter', 'clearFilter'] } })
  await expect(h.app.getByText('Action "changeParameter" is not allowed.')).toBeVisible()
  await expect(h.app.getByText('Filtered Region to West.')).toBeVisible()
  const applied = await filters(h)
  expect(applied).toHaveLength(1)
  expect((applied[0][0] as Array<{ target: unknown }>)[0].target).toEqual(REGION)
})

test('W15 a kind the author turned off is refused even inside the ceiling; clearFilter follows the applyFilter toggle', async ({ page }) => {
  const h = await answer(page, [
    fence({ action: 'selectMarks', field: 'Region', values: ['West'] }),
    fence({ action: 'clearFilter', field: 'Region' }),
    fence({ action: 'changeParameter', parameter: 'Growth Rate', value: '0.07' }),
  ].join('\n\n'), { objects: { writeback: { selectMarks: false, applyFilter: false } } })
  await expect(h.app.getByText('Action "selectMarks" is not allowed.')).toBeVisible()
  await expect(h.app.getByText('Action "clearFilter" is not allowed.')).toBeVisible()
  await expect(h.app.getByText('Set Growth Rate to 0.07.')).toBeVisible()
  expect(await h.hostCalls('select')).toHaveLength(0)
  expect(await filters(h)).toHaveLength(1)
})

test('W16 applyFilter with an unknown value lists the valid values and changes nothing', async ({ page }) => {
  const h = await answer(page, actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['Atlantis'] }))
  await expect(actionUi(h.app)).toHaveText('No Region value matches Atlantis. Valid values: West, East.')
  expect(await filters(h)).toHaveLength(0)
})

test('P1 the actions preamble lists only the kinds the author enabled', async ({ page }) => {
  const all = await answer(page, 'ok')
  expect(all.lastPrompt()).toContain('emitting a fenced powerbi-action JSON block with one of: applyFilter, clearFilter, selectMarks, changeParameter, openUrl. The user must confirm before openUrl run.')

  const some = await answer(await page.context().newPage(), 'ok', { objects: { writeback: { selectMarks: false, openUrl: false } } })
  expect(some.lastPrompt()).toContain('with one of: applyFilter, clearFilter, changeParameter. applyFilter replaces')
  expect(some.lastPrompt()).not.toContain('must confirm')
  expect(some.lastPrompt()).not.toContain('openUrl')

  const none = await answer(await page.context().newPage(), 'ok', { objects: { writeback: { applyFilter: false, selectMarks: false, changeParameter: false, openUrl: false } } })
  expect(none.lastPrompt()).toContain('Fields: Region (text)')
  expect(none.lastPrompt()).not.toContain('powerbi-action')
  // The hint follows author settings only; the admin ceiling is enforced at the chip (W13, W14), not in the hint.
})

test('P2 with "prompt before applying" the preamble says every kind needs a confirmation', async ({ page }) => {
  const h = await answer(page, 'ok', { objects: { writeback: { promptApplyFilter: true, openUrl: false } } })
  expect(h.lastPrompt()).toContain('The user must confirm before applyFilter, clearFilter, selectMarks, changeParameter run.')
})
