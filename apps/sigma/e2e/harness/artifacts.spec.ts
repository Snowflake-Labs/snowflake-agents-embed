/**
 * R1-R5: rich artifacts from captured agent:run streams on the real extension build (T1, every PR).
 */
import { expect, test } from '@playwright/test'
import { harnessAsk, openHarness } from './harness.js'
import { fixtureSse, mapTurn, tableTurn } from './sse.js'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

const lastAssistant = (page: import('@playwright/test').Page) => page.locator('.turn-assistant').last()

test('R1 a chart renders and Download visualization saves an SVG', async ({ page }) => {
  await openHarness(page, { reply: () => fixtureSse('chart') })
  await harnessAsk(page, 'sales by region chart')
  const turn = lastAssistant(page)
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 15_000 })
  const chart = turn.locator('.chart-artifact')
  await expect(chart).toBeVisible()
  await expect(chart.locator('svg, canvas').first()).toBeVisible({ timeout: 15_000 })

  await chart.getByLabel('Download visualization').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    chart.getByRole('button', { name: 'Save as SVG' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.svg$/)
  await expect(chart.locator('.chart-export-error')).toHaveCount(0)
})

test('R2 a table renders every row, and a truncated result says so', async ({ page }) => {
  await openHarness(page, { reply: (n) => (n === 1 ? tableTurn(5) : tableTurn(4, 250)) })
  await harnessAsk(page, 'sales by region table')
  let table = lastAssistant(page).locator('.table-artifact')
  await expect(table).toBeVisible()
  await expect(table.locator('.tr')).toHaveCount(5)
  await expect(table).toContainText('Region 5')
  await expect(table.locator('.row-count')).toHaveText('5 rows')
  await expect(table.locator('.truncation-banner')).toHaveCount(0)

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    table.getByRole('button', { name: 'Download CSV' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.csv$/)

  await harnessAsk(page, 'bigger table')
  table = lastAssistant(page).locator('.table-artifact')
  await expect(table.locator('.truncation-banner')).toHaveText('Showing 4 of 250 rows')
})

test('R3 SQL shows in the steps when SQL is on, and Copy writes it to the clipboard', async ({ page }) => {
  await openHarness(page, { reply: () => fixtureSse('chart') })
  await page.getByRole('button', { name: 'SQL', exact: true }).click()
  await harnessAsk(page, 'sales by region')
  const turn = lastAssistant(page)
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 15_000 })
  await turn.locator('button.steps-toggle').click()
  const block = turn.locator('.sql-block').first()
  await expect(block).toBeVisible()
  await block.locator('button.sql-toggle').click()
  const sql = (await block.locator('.sql-content').textContent())!.trim()
  expect(sql).toMatch(/select/i)
  await block.locator('button.sql-copy-btn').click()
  await expect(block.locator('button.sql-copy-btn')).toHaveText('✓ Copied')
  expect((await page.evaluate(() => navigator.clipboard.readText())).trim()).toBe(sql)
})

test('R3b with SQL off no SQL block renders', async ({ page }) => {
  await openHarness(page, { reply: () => fixtureSse('chart') })
  await harnessAsk(page, 'sales by region')
  const turn = lastAssistant(page)
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 15_000 })
  await turn.locator('button.steps-toggle').click()
  await expect(turn.locator('.sql-block')).toHaveCount(0)
})

test('R4 citation chips open a popover with the source title and snippet', async ({ page }) => {
  await openHarness(page, { reply: () => fixtureSse('citations') })
  await harnessAsk(page, 'what do reviews say about bookcases')
  const turn = lastAssistant(page)
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 15_000 })
  const chip = turn.locator('button.citation-chip').first()
  await expect(chip).toBeVisible()
  await chip.click()
  const pop = turn.locator('.citation-popover[role=tooltip]')
  await expect(pop).toBeVisible()
  await expect(pop.locator('.citation-title')).not.toBeEmpty()
  await expect(pop.locator('.citation-snippet')).not.toBeEmpty()
  await expect(turn.locator('button.view-sources-btn')).toBeVisible()
})

test('R5 a map renders (soft: WebGL may be unavailable headless)', async ({ page }) => {
  await openHarness(page, { reply: () => mapTurn() })
  await harnessAsk(page, 'store locations')
  const turn = lastAssistant(page)
  await expect(turn).toContainText('Here are the store locations.')
  const map = turn.locator('.map-artifact')
  await expect(map).toBeVisible()
  const failed = await map.getByText('Unable to display map').count()
  if (failed) {
    test.info().annotations.push({ type: 'R5', description: 'map fell back to "Unable to display map" (no WebGL)' })
    return
  }
  await expect.soft(map.locator('canvas').first()).toBeVisible({ timeout: 15_000 })
  await expect.soft(map.getByLabel('Fit to data')).toBeVisible()
})
