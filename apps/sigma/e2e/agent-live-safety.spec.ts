import { test, expect, type Page } from '@playwright/test'
import { liveSkipReason, loadRepoEnv, testControls, workbookUrl } from './load-env.js'
import { captureAgentRun, overrideCeiling, serveLocalDist } from './helpers/agentMock.js'
import { liveControls } from './helpers/controls.js'
import { ask, newChat, openWorkbook, type Ext } from './helpers/extension.js'
import { controlSnapshot, lastActionUi, runAction, settled } from './helpers/flow.js'

loadRepoEnv()
const { number: NUM } = testControls()

// Real agent. The ceiling variant (E2E_WRITEBACK_OFF=1) patches GET /api/config in the page, so it exercises
// the client-side ceiling against the real stack without redeploying the service.
// The others run against any ceiling that allows setControl and clearControl.

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

async function open(page: Page) {
  await serveLocalDist(page)
  const capture = await captureAgentRun(page)
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  return { ext, capture }
}

async function turnDone(ext: Ext) {
  await expect(ext.getByRole('button', { name: /Stop/ })).toHaveCount(0, { timeout: 180_000 })
}

test('@live ceiling: clearControl denied by the live admin ceiling even when the agent emits it', async ({ page }) => {
  test.skip(!process.env.E2E_CEILING_SETCONTROL, 'set E2E_CEILING_SETCONTROL=1')
  await overrideCeiling(page, { allowWriteback: true, writebackKinds: ['setControl'] })
  const { ui, controls, before } = await runAction(page, { action: 'clearControl', control: 'Region' })
  await expect(ui).toHaveClass(/writeback-action-error/)
  await expect(ui).toHaveText(/Action "clearControl" is not allowed/)
  expect(controlSnapshot(await controls())).toEqual(controlSnapshot(before))
})

test('@live streaming: no parse-error chip while the reply streams; action runs after the turn is final', async ({ page }) => {
  const { ext } = await open(page)
  await ask(page, ext, 'use a sigma-action to set the Region control to North only')
  const turn = ext.locator('.turn-assistant').last()
  let sawError = false
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (await turn.locator('.writeback-action-error').count()) { sawError = true; break }
    if ((await ext.getByRole('button', { name: /Stop/ }).count()) === 0 && (await turn.locator('.writeback-action-status').count())) break
    await page.waitForTimeout(250)
  }
  expect(sawError, 'parse error chip appeared during streaming').toBe(false)
  const ui = lastActionUi(ext).first()
  expect(await settled(ui)).toMatch(/Set Region to .*North/)
})

test('@live writeback off: every action denied and the live agent changes nothing', async ({ page }) => {
  test.skip(!process.env.E2E_WRITEBACK_OFF, 'set E2E_WRITEBACK_OFF=1')
  await overrideCeiling(page, { allowWriteback: false, writebackKinds: [] })
  const { ui, controls, before } = await runAction(page, { action: 'setControl', control: 'Region', values: ['North'] })
  await expect(ui).toHaveClass(/writeback-action-error/)
  await expect(ui).toHaveText(/not allowed|disabled/)
  expect(controlSnapshot(await controls())).toEqual(controlSnapshot(before))

  const live = await open(page)
  const reading = controlSnapshot(await liveControls(page, live.ext, live.capture))
  await turnDone(live.ext)
  await ask(page, live.ext, 'set the Region control to North only')
  await turnDone(live.ext)
  const chip = lastActionUi(live.ext)
  if (await chip.count()) expect(await settled(chip.first())).not.toMatch(/^Set Region/)
  expect(controlSnapshot(await liveControls(page, live.ext, live.capture))).toEqual(reading)
})

test('@live unknown control and out-of-range value leave the controls unchanged', async ({ page }) => {
  const { ext, capture } = await open(page)
  const before = controlSnapshot(await liveControls(page, ext, capture))
  await turnDone(ext)

  await ask(page, ext, 'set the Planet control to Mars')
  await turnDone(ext)
  const ui = lastActionUi(ext)
  if (await ui.count()) expect(await settled(ui.first())).not.toMatch(/^Set Planet/)
  expect(controlSnapshot(await liveControls(page, ext, capture))).toEqual(before)
  await turnDone(ext)

  await newChat(ext)
  await ask(page, ext, `set the ${NUM} control to the word banana`)
  await turnDone(ext)
  const ui2 = lastActionUi(ext)
  if (await ui2.count()) expect(await settled(ui2.first())).not.toMatch(/ to banana/i)
  expect(controlSnapshot(await liveControls(page, ext, capture))).toEqual(before)
})
