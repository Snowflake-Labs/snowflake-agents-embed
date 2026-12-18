import { test, expect, type Page } from '@playwright/test'
import { liveSkipReason, loadRepoEnv, testControls, workbookUrl } from './load-env.js'
import { captureAgentRun, serveLocalDist } from './helpers/agentMock.js'
import { controlNamed, liveControls } from './helpers/controls.js'
import { ask, newChat, openWorkbook, type Ext } from './helpers/extension.js'
import { lastActionUi, settled } from './helpers/flow.js'

loadRepoEnv()
const { date: DATE, number: NUM } = testControls()
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Real agent (LLM). Lenient: checks the agent emits a valid sigma-action and the control ends up changed.
// Control state is read back through the plugin's own context preamble (never Sigma's DOM).
// Control changes in a viewing session are not saved, so the persistent workbook is unchanged after a reload.
// Run with: npx playwright test --config apps/sigma/e2e/playwright.config.ts --project=live

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

async function openLive(page: Page) {
  await serveLocalDist(page)
  const capture = await captureAgentRun(page)
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  return { ext, capture }
}

async function turnDone(ext: Ext) {
  await expect(ext.getByRole('button', { name: /Stop/ })).toHaveCount(0, { timeout: 180_000 })
}

async function actionFor(page: Page, ext: Ext, prompt: string) {
  await ask(page, ext, prompt)
  const ui = lastActionUi(ext).first()
  await expect(ui, 'agent should reply with a sigma-action block').toBeVisible({ timeout: 150_000 })
  await expect(ui).not.toHaveClass(/writeback-action-error/)
  return ui
}

async function readBack(page: Page, ext: Ext, capture: Awaited<ReturnType<typeof openLive>>['capture'], name: string) {
  await turnDone(ext)
  await liveControls(page, ext, capture)
  const reading = controlNamed(capture.lastPrompt(), name)
  await turnDone(ext)
  return reading
}

test('@live set the Region control to South only', async ({ page }) => {
  const { ext, capture } = await openLive(page)
  const ui = await actionFor(page, ext, 'use a sigma-action to set the Region control to South only')
  expect(await settled(ui)).toMatch(/Set Region to .*South/)
  expect((await readBack(page, ext, capture, 'Region'))?.value).toMatch(/South/)
})

test(`@live set ${NUM} to at least 5000`, async ({ page }) => {
  const { ext, capture } = await openLive(page)
  const ui = await actionFor(page, ext, `set the ${NUM} control to a minimum of 5000 with no maximum`)
  expect(await settled(ui)).toMatch(new RegExp(`Set ${esc(NUM)} to .*5000`))
  expect((await readBack(page, ext, capture, NUM))?.value).toMatch(/5000/)
})

test(`@live set the ${DATE} range to 2023`, async ({ page }) => {
  const { ext, capture } = await openLive(page)
  const ui = await actionFor(page, ext, `set the ${DATE} control from 2023-01-01 to 2023-12-31`)
  expect(await settled(ui)).toMatch(new RegExp(`Set ${esc(DATE)} to`))
  expect((await readBack(page, ext, capture, DATE))?.value).toMatch(/2023-01-01.*2023-12-31/)
})

test('@live clear the Region control', async ({ page }) => {
  const { ext, capture } = await openLive(page)
  const ui = await actionFor(page, ext, 'clear the Region control')
  expect(await settled(ui)).toMatch(/Cleared Region/)
  expect((await readBack(page, ext, capture, 'Region'))?.value ?? '').not.toMatch(/South.*North|North.*South/)
})
