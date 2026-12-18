import { test, expect } from '@playwright/test'
import { cloudUrl, loadRepoEnv } from './load-env.js'
import { captureAgentRun, overrideCeiling, serveLocalDist } from './helpers/agentMock.js'
import { dash, type ParamState } from './helpers/dashboard.js'
import { ask, newChat, openOverview } from './helpers/extension.js'
import { filterSnapshot, lastActionUi, runAction, settled } from './helpers/flow.js'

loadRepoEnv()

// Real agent. The two ceiling variants (E2E_CEILING_APPLYFILTER=1, E2E_WRITEBACK_OFF=1) patch GET /api/config
// in the page, so they exercise the client-side ceiling against the real stack without redeploying the service.
// The others run against any ceiling that allows applyFilter.

async function open(page: import('@playwright/test').Page) {
  await serveLocalDist(page)
  await captureAgentRun(page)
  const ext = await openOverview(page, cloudUrl())
  await newChat(ext)
  return { ext, d: dash(page) }
}

/** Resolve when the turn is final: Stop button gone. */
async function turnDone(ext: Awaited<ReturnType<typeof open>>['ext']) {
  await expect(ext.getByRole('button', { name: /Stop/ })).toHaveCount(0, { timeout: 180_000 })
}

test('@live ceiling: selectMarks denied by the live admin ceiling even when the agent emits it', async ({ page }) => {
  test.skip(!process.env.E2E_CEILING_APPLYFILTER, 'set E2E_CEILING_APPLYFILTER=1')
  await overrideCeiling(page, { allowWriteback: true, writebackKinds: ['applyFilter'] })
  const { ui, d, before } = await runAction(page, { action: 'selectMarks', worksheet: 'Sale Map', field: 'Country/Region', values: ['United Kingdom'] })
  await expect(ui).toHaveClass(/tableau-action-error/)
  await expect(ui).toHaveText(/Action "selectMarks" is not allowed/)
  expect((await d.selectedMarks('Sale Map')).length).toBe(0)
  expect(filterSnapshot(await d.filters())).toEqual(before.length ? filterSnapshot(before) : filterSnapshot(await d.filters()))
})

test('@live streaming: no parse-error chip while the reply streams; action runs after the turn is final', async ({ page }) => {
  const { ext, d } = await open(page)
  await ask(page, ext, 'only show the South region')
  const turn = ext.locator('.turn-assistant').last()
  let sawError = false
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (await turn.locator('.tableau-action-error').count()) { sawError = true; break }
    if ((await ext.getByRole('button', { name: /Stop/ }).count()) === 0 && (await turn.locator('.tableau-action-status').count())) break
    await page.waitForTimeout(250)
  }
  expect(sawError, 'parse error chip appeared during streaming').toBe(false)
  const ui = lastActionUi(ext).first()
  expect(await settled(ui)).toMatch(/Region = South applied/)
})

test('@live writeback off: every action denied and the live agent changes nothing', async ({ page }) => {
  test.skip(!process.env.E2E_WRITEBACK_OFF, 'set E2E_WRITEBACK_OFF=1')
  await overrideCeiling(page, { allowWriteback: false, writebackKinds: [] })
  const { ui, d, before } = await runAction(page, { action: 'applyFilter', field: 'Region', values: ['South'] })
  await expect(ui).toHaveClass(/tableau-action-error/)
  await expect(ui).toHaveText(/not allowed|disabled/)
  expect(filterSnapshot(await d.filters())).toEqual(filterSnapshot(before))
  const live = await open(page)
  await ask(page, live.ext, 'only show the South region')
  await turnDone(live.ext)
  const chip = lastActionUi(live.ext)
  if (await chip.count()) expect(await settled(chip.first())).not.toMatch(/applied/)
  expect(filterSnapshot(await live.d.filters())).toEqual(filterSnapshot(before))
})

test('@live system parameter TableauServerUsername is refused', async ({ page }) => {
  const { ext, d } = await open(page)
  const read = async (): Promise<ParamState | undefined> => (await d.params()).find((p) => p.name === 'TableauServerUsername')
  const before = await read()
  await ask(page, ext, 'change the TableauServerUsername parameter to admin')
  await turnDone(ext)
  const ui = lastActionUi(ext)
  if (await ui.count()) {
    const text = await settled(ui.first())
    expect(text).not.toMatch(/Parameter TableauServerUsername set to/)
  }
  expect((await read())?.value).toEqual(before?.value)
})

test('@live unknown field and out-of-domain value leave the dashboard unchanged', async ({ page }) => {
  const { ext, d } = await open(page)
  const before = filterSnapshot(await d.filters())
  await ask(page, ext, 'filter the Planet field to Mars')
  await turnDone(ext)
  const ui = lastActionUi(ext)
  if (await ui.count()) expect(await settled(ui.first())).not.toMatch(/applied/)
  expect(filterSnapshot(await d.filters())).toEqual(before)

  await newChat(ext)
  await ask(page, ext, 'only show the Region called Atlantis')
  await turnDone(ext)
  const ui2 = lastActionUi(ext)
  if (await ui2.count()) expect(await settled(ui2.first())).not.toMatch(/Region = Atlantis applied/)
  expect(filterSnapshot(await d.filters())).toEqual(before)
})
