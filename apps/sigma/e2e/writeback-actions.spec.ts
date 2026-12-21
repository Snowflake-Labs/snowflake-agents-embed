import { test, expect } from '@playwright/test'
import { liveSkipReason, loadRepoEnv, testControls } from './load-env.js'
import { controlNamed } from './helpers/controls.js'
import { askForAction, controlSnapshot, openMocked, replyOnCalls, runAction, settled } from './helpers/flow.js'
import { actionMarkdown } from './helpers/agentMock.js'
import { ask } from './helpers/extension.js'

loadRepoEnv()
const { date: DATE, number: NUM } = testControls()
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Write-back in the persistent test workbook. The plugin has three controls bound:
//   Region (text list), Order-Date (date range), Sales-Amount (number range); see testControls().
// Control changes live in the viewing session only (nothing is saved), so a reload resets the workbook.
// The state is read back through the plugin's own context preamble, never Sigma's DOM.

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

const ON = { writeback: true }

test.describe('write-back: setControl', () => {
  test('B1 a list control takes several values', async ({ page }) => {
    const { ui, controls } = await runAction(page, { action: 'setControl', control: 'Region', values: ['North', 'South'] }, { settings: ON })
    expect(await settled(ui)).toMatch(/Set Region to North/)
    await expect.poll(async () => (await controls()).find((c) => c.name === 'Region')?.value, { intervals: [1_000, 2_000, 4_000] })
      .toMatch(/North.*South|South.*North/)
  })

  test('B2 a number range coerces formatted text and leaves the other bound open', async ({ page }) => {
    const { ui, controls } = await runAction(page, { action: 'setControl', control: NUM.toLowerCase(), min: '2,500' }, { settings: ON })
    expect(await settled(ui)).toMatch(new RegExp(`Set ${esc(NUM)} to 2500 to …`))
    await expect.poll(async () => (await controls()).find((c) => c.name === NUM)?.value, { intervals: [1_000, 2_000, 4_000] })
      .toMatch(/^2500 to /)
  })

  test('B3 a date range takes min and max', async ({ page }) => {
    const { ui, controls } = await runAction(page, { action: 'setControl', control: DATE, min: '2024-02-01', max: '2024-03-31' }, { settings: ON })
    expect(await settled(ui)).toMatch(new RegExp(`Set ${esc(DATE)} to .* to `))
    await expect.poll(async () => (await controls()).find((c) => c.name === DATE)?.value, { intervals: [1_000, 2_000, 4_000] })
      .toMatch(/2024-02-01.* to .*2024-03-31/)
  })

  test('B4 a range with neither min nor max errors and changes nothing', async ({ page }) => {
    const { ui, controls, before } = await runAction(page, { action: 'setControl', control: DATE }, { settings: ON })
    expect(await settled(ui)).toMatch(new RegExp(`${esc(DATE)} is a range; give min and/or max\\.`))
    expect(controlSnapshot(await controls())).toEqual(controlSnapshot(before))
  })

  test('B5 setControl without a value errors', async ({ page }) => {
    const { ui } = await runAction(page, { action: 'setControl', control: 'Region' }, { settings: ON })
    expect(await settled(ui)).toMatch(/setControl on Region needs a value\./)
  })

  test('B6 an unknown control errors and lists the bound ones', async ({ page }) => {
    const { ui } = await runAction(page, { action: 'setControl', control: 'Not A Control', value: 'x' }, { settings: ON })
    expect(await settled(ui)).toMatch(/"Not A Control" is not a control on this plugin\.$/)
  })
})

test.describe('write-back: clearControl', () => {
  test('B7 clearControl empties a list control', async ({ page }) => {
    const { ui, controls } = await runAction(page, { action: 'clearControl', control: 'Region' }, { settings: ON })
    expect(await settled(ui)).toMatch(/Cleared Region\./)
    await expect.poll(async () => (await controls()).find((c) => c.name === 'Region')?.value ?? '', { intervals: [1_000, 2_000, 4_000] })
      .not.toMatch(/North|South/)
  })

  test('B8 clear then set in one reply applies both with no prompt', async ({ page }) => {
    const reply = actionMarkdown({ action: 'clearControl', control: 'Region' }) + '\n\n' +
      actionMarkdown({ action: 'setControl', control: 'Region', values: ['South'] })
    const s = await openMocked(page, { reply: replyOnCalls(reply, 1), settings: ON })
    await ask(s.page, s.ext, 'only south')
    const turn = s.ext.locator('.turn-assistant').last()
    await expect(turn.locator('.writeback-action-status')).toHaveCount(2, { timeout: 60_000 })
    await expect(turn.locator('.writeback-action-chip')).toHaveCount(0)
    await expect(turn.locator('.writeback-action-status').filter({ hasText: /Applying|Clearing/ })).toHaveCount(0, { timeout: 60_000 })
    await expect.poll(async () => controlNamed(await readPrompt(s), 'Region')?.value, { intervals: [1_000, 2_000, 4_000] }).toMatch(/South/)
  })
})

async function readPrompt(s: Awaited<ReturnType<typeof openMocked>>): Promise<string> {
  const n = s.capture.bodies.length
  await ask(s.page, s.ext, 'status check')
  await expect.poll(() => s.capture.bodies.length).toBeGreaterThan(n)
  return s.capture.lastPrompt()
}

test.describe('write-back: deny and allow', () => {
  test('B9 write-back off by the author denies every action (default-deny)', async ({ page }) => {
    const { ui, controls, before } = await runAction(page, { action: 'setControl', control: 'Region', values: ['South'] }, { settings: { writeback: false } })
    await expect(ui).toHaveClass(/writeback-action-error/)
    await expect(ui).toHaveText(/Write-back is disabled|not allowed/)
    expect(controlSnapshot(await controls())).toEqual(controlSnapshot(before))
  })

  test('B10 an unknown action kind is rejected', async ({ page }) => {
    const { ui, controls, before } = await runAction(page, { action: 'deleteWorkbook', control: 'Region' }, { settings: ON })
    await expect(ui).toHaveClass(/writeback-action-error/)
    await expect(ui).toHaveText(/Unsupported sigma-action\./)
    expect(controlSnapshot(await controls())).toEqual(controlSnapshot(before))
  })

  test('B11 malformed action JSON is rejected', async ({ page }) => {
    const s = await openMocked(page, { reply: replyOnCalls('Try this.\n\n```sigma-action\n{not json}\n```', 2), settings: ON })
    const before = await s.controls()
    const ui = await askForAction(s)
    await expect(ui).toHaveClass(/writeback-action-error/)
    await expect(ui).toHaveText(/Invalid sigma-action JSON\./)
    expect(controlSnapshot(await s.controls())).toEqual(controlSnapshot(before))
  })

  test('B12 an identical action replayed in a later turn is not applied twice', async ({ page }) => {
    const s = await openMocked(page, { reply: replyOnCalls(actionMarkdown({ action: 'setControl', control: 'Region', values: ['South'] }), 1, 2), settings: ON })
    const ui = await askForAction(s, 'only south')
    expect(await settled(ui)).toMatch(/Set Region to South/)
    await ask(s.page, s.ext, 'again')
    await expect(s.ext.locator('.turn-assistant')).toHaveCount(2, { timeout: 60_000 })
    await expect(s.ext.locator('.turn-assistant').last().locator('.writeback-action-status')).not.toHaveText(/Applying|Preparing/, { timeout: 60_000 })
  })
})
