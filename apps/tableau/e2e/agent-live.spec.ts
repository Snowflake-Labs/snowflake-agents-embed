import { test, expect } from '@playwright/test'
import { cloudUrl, loadRepoEnv } from './load-env.js'
import { captureAgentRun, serveLocalDist } from './helpers/agentMock.js'
import { dash, hasEmptyCategorical } from './helpers/dashboard.js'
import { ask, newChat, openOverview } from './helpers/extension.js'
import { expectDashboardPopulated, lastActionUi, settled } from './helpers/flow.js'

loadRepoEnv()

// Real agent (LLM). Lenient: checks the agent emits a valid action and the dashboard survives it.
// Run with: npx playwright test --config apps/tableau/e2e/playwright.config.ts --project=live

async function openLive(page: import('@playwright/test').Page) {
  await serveLocalDist(page)
  const capture = await captureAgentRun(page)
  const ext = await openOverview(page, cloudUrl())
  await newChat(ext)
  return { ext, d: dash(page), capture }
}

async function actionFor(page: import('@playwright/test').Page, ext: Awaited<ReturnType<typeof openLive>>['ext'], prompt: string) {
  await ask(page, ext, prompt)
  const ui = lastActionUi(ext).first()
  await expect(ui, 'agent should reply with a tableau-action block').toBeVisible({ timeout: 150_000 })
  await expect(ui).not.toHaveClass(/tableau-action-error/)
  return ui
}

test('@live filter order date from 2021 onwards', async ({ page }) => {
  const { ext, d } = await openLive(page)
  const ui = await actionFor(page, ext, 'filter order date from 2021 onwards')
  expect(await settled(ui)).toMatch(/Order Date set (from )?2021-01-01/)
  expect(hasEmptyCategorical(await d.filters(), 'Order Date')).toBe(false)
  await expectDashboardPopulated(d)
})

test('@live only show the North region', async ({ page }) => {
  const { ext, d } = await openLive(page)
  const ui = await actionFor(page, ext, 'only show the North region')
  expect(await settled(ui)).toMatch(/Region = North applied/)
  for (const f of (await d.filters()).filter((x) => x.fieldName === 'Region')) expect(f.values).toEqual(['North'])
  await expectDashboardPopulated(d)
})

test('@live set a parameter', async ({ page }) => {
  const { ext, d } = await openLive(page)
  const p = (await d.params()).find((x) => x.name !== 'TableauServerUsername')
  test.skip(!p, 'no parameters on the Overview')
  const target = p!.allowable?.find((v) => v !== String(p!.value))
  const ask = target ? `set the ${p!.name} parameter to "${target}"` : `change the ${p!.name} parameter to a different allowed value`
  const ui = await actionFor(page, ext, ask)
  expect(await settled(ui)).toMatch(new RegExp(`Parameter ${p!.name} set to`))
})

test('@live select the United Kingdom on the map', async ({ page }) => {
  const { ext, d } = await openLive(page)
  const ui = await actionFor(page, ext, 'select the United Kingdom on the map')
  expect(await settled(ui)).toMatch(/Selected .*United Kingdom/)
  await expect.poll(async () => (await d.selectedMarks('Sale Map')).some((r) => Object.values(r).includes('United Kingdom'))).toBe(true)
})

test('@live clear the region filter', async ({ page }) => {
  const { ext, d } = await openLive(page)
  await d.applyCategoricalAsUser((await d.sheetNames())[0], 'Region', ['North'])
  const ui = await actionFor(page, ext, 'clear the region filter')
  expect(await settled(ui)).toMatch(/Region cleared/)
  await expectDashboardPopulated(d)
})
