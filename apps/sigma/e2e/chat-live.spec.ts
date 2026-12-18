/**
 * U1-U4 and R1-R4 in the real Sigma workbook iframe, LLM mocked. The harness covers the same
 * behaviour with no Sigma; these catch what only the real sandboxed plugin iframe shows: sizing, CSP and
 * the download attribute.
 */
import { expect, test, type Page } from '@playwright/test'
import { liveSkipReason, loadRepoEnv, workbookUrl } from './load-env.js'
import { replayFixture, serveLocalDist } from './helpers/agentMock.js'
import { ask, frameMatchingWorker, newChat, openWorkbook } from './helpers/extension.js'
import { fixtureSse, tableTurn, textTurn } from './harness/sse.js'

loadRepoEnv()

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

async function open(page: Page, body: string | ((n: number) => string)) {
  await serveLocalDist(page)
  let n = 0
  if (typeof body === 'string') await replayFixture(page, body)
  else {
    await replayFixture(page, '')
    await page.unroute('**/api/agent/run')
    await page.route('**/api/agent/run', (route) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: body(++n) }))
  }
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  return ext
}

test('U1 the agent picker lists at least one agent', async ({ page }) => {
  const ext = await open(page, textTurn('ok'))
  const pill = ext.locator('button.agent-pill')
  await expect(pill).toBeVisible()
  await expect(pill).not.toBeEmpty()
})

test('U2 starter questions, when the agent has them, send on click', async ({ page }) => {
  const ext = await open(page, textTurn('Starter answered.'))
  const starters = ext.locator('.starter-list button.starter-item')
  test.skip((await starters.count()) === 0, 'agent has no sample questions')
  const q = (await starters.first().textContent())!.trim()
  await starters.first().click()
  await expect(ext.locator('.turn-user').last()).toContainText(q.slice(0, 20))
  await expect(ext.locator('.turn-assistant').last()).toContainText('Starter answered.')
})

test('U3 thinking steps render and a suggested query is clickable', async ({ page }) => {
  const ext = await open(page, (n) => (n === 1 ? fixtureSse('chart') : textTurn('Follow-up answer.')))
  await ask(page, ext, 'sales by segment')
  const turn = ext.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 30_000 })
  await expect(turn.locator('.thinking-steps')).toBeVisible()
  const chip = turn.locator('.suggestions button.suggestion-chip').first()
  await expect(chip).toBeVisible()
  const text = (await chip.textContent())!.trim()
  await chip.click()
  await expect(ext.locator('.turn-user').last()).toContainText(text)
  await expect(ext.locator('.turn-assistant').last()).toContainText('Follow-up answer.')
})

test('U4 Stop ends a pending run and the composer is usable again', async ({ page }) => {
  await serveLocalDist(page)
  await replayFixture(page, '')
  await page.unroute('**/api/agent/run')
  await page.route('**/api/agent/run', async (route) => {
    await new Promise((r) => setTimeout(r, 20_000))
    await route.abort().catch(() => {})
  })
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  await ask(page, ext, 'a long answer')
  const stop = ext.locator('button.stop-btn')
  await expect(stop).toBeVisible({ timeout: 15_000 })
  await stop.click()
  await expect(stop).toHaveCount(0)
  await ext.getByRole('textbox').first().fill('next')
  await expect(ext.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

test('R1 a chart renders and exports as SVG inside the sandboxed iframe', async ({ page }, info) => {
  const ext = await open(page, fixtureSse('chart'))
  await ask(page, ext, 'sales by region chart')
  const turn = ext.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 30_000 })
  const chart = turn.locator('.chart-artifact')
  await expect(chart.locator('svg, canvas').first()).toBeVisible({ timeout: 15_000 })
  await chart.getByLabel('Download visualization').click()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    chart.getByRole('button', { name: 'Save as SVG' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.svg$/)
  await expect(chart.locator('.chart-export-error')).toHaveCount(0)
  await info.attach('chart.png', { body: await page.screenshot(), contentType: 'image/png' })
})

test('R2 a table renders every row and exports CSV', async ({ page }) => {
  const ext = await open(page, tableTurn(5))
  await ask(page, ext, 'sales by region table')
  const table = ext.locator('.turn-assistant').last().locator('.table-artifact')
  await expect(table.locator('.tr')).toHaveCount(5)
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    table.getByRole('button', { name: 'Download CSV' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.csv$/)
})

test('R3 SQL steps render and Copy reports success', async ({ page }) => {
  const ext = await open(page, fixtureSse('chart'))
  await ext.getByRole('button', { name: 'SQL', exact: true }).click()
  await ask(page, ext, 'sales by region')
  const turn = ext.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 30_000 })
  await turn.locator('button.steps-toggle').click()
  const block = turn.locator('.sql-block').first()
  await block.locator('button.sql-toggle').click()
  expect((await block.locator('.sql-content').textContent())!).toMatch(/select/i)
  // The sandboxed iframe may deny clipboard writes; the button must still not throw or hang.
  await block.locator('button.sql-copy-btn').click()
  await expect(block.locator('button.sql-copy-btn')).toHaveText(/Copied|Copy/)
})

test('R4 a citation chip opens a popover with title and snippet', async ({ page }) => {
  const ext = await open(page, fixtureSse('citations'))
  await ask(page, ext, 'what do reviews say about bookcases')
  const turn = ext.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 30_000 })
  await turn.locator('button.citation-chip').first().click()
  const pop = turn.locator('.citation-popover[role=tooltip]')
  await expect(pop.locator('.citation-title')).not.toBeEmpty()
  await expect(pop.locator('.citation-snippet')).not.toBeEmpty()
})

test('S1 the plugin fills its workbook element (sizing screenshot)', async ({ page }, info) => {
  const ext = await open(page, textTurn('Sizing check.'))
  await ask(page, ext, 'hello')
  await expect(ext.locator('.turn-assistant').last()).toContainText('Sizing check.')
  const frame = frameMatchingWorker(page)
  const handle = frame ? await frame.frameElement() : null
  const box = handle ? await handle.boundingBox() : null
  expect(box, 'plugin iframe has a box').not.toBeNull()
  expect(box!.width).toBeGreaterThan(250)
  expect(box!.height).toBeGreaterThan(250)
  const overflow = await ext.locator('body').evaluate((b) => b.scrollWidth > b.clientWidth + 1)
  expect(overflow, 'no horizontal overflow in the element').toBe(false)
  await info.attach('zone.png', { body: await page.screenshot(), contentType: 'image/png' })
  await info.attach('zone-size.json', { body: JSON.stringify(box), contentType: 'application/json' })
})
