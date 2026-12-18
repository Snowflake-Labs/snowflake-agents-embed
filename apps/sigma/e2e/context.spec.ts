import { test, expect } from '@playwright/test'
import { liveSkipReason, loadRepoEnv } from './load-env.js'
import { ask, newChat } from './helpers/extension.js'
import { openMocked, type Session } from './helpers/flow.js'
import { overrideCeiling } from './helpers/agentMock.js'
import { parseControls } from './helpers/controls.js'

loadRepoEnv()

// What the plugin tells the agent: capture /api/agent/run bodies (canned reply, no LLM).

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

/** Ask and return the context preamble text of that request. */
async function promptFor(s: Session, question: string): Promise<string> {
  const n = s.capture.bodies.length
  await ask(s.page, s.ext, question)
  await expect.poll(() => s.capture.bodies.length, { message: 'agent:run was not called' }).toBeGreaterThan(n)
  await expect(s.ext.locator('.turn-assistant').nth(n)).toContainText('Noted.')
  return s.capture.lastPrompt()
}

/** Rows of the `Data rows (...)` block: header excluded, truncation marker excluded. */
function dataRows(prompt: string): number {
  const block = prompt.split(/^Data rows \([^)]*\):\n/m)[1]
  if (!block) return 0
  const lines = block.split('\n').filter((l) => l.trim() && !l.startsWith('# truncated'))
  return Math.max(0, lines.length - 1)
}

// Sigma sends rows only for the columns picked in the plugin's Columns option; the harness covers capping.
const NO_ROWS = 'no data rows from Sigma: pick Columns in the plugin editor panel of the test workbook'

test('D1 preamble lists the workbook columns and controls, plus the write-back schema', async ({ page }, info) => {
  const s = await openMocked(page, { settings: { writeback: true } })
  const prompt = await promptFor(s, 'what am I looking at?')
  await info.attach('prompt.txt', { body: prompt, contentType: 'text/plain' })
  expect(prompt).toContain('Context — the user is viewing a Sigma workbook.')
  expect(prompt).toMatch(/Columns: [^.]*\(/)
  expect(parseControls(prompt).length).toBeGreaterThan(0)
  expect(prompt).toContain('sigma-action')
})

test('D2 an unchanged preamble is sent once per thread; a new chat restates it', async ({ page }) => {
  const s = await openMocked(page)
  const before = parseControls(await promptFor(s, 'what are the controls?'))
  test.skip(before.length === 0, 'no controls bound to the plugin in the test workbook')
  // The workbook is persistent and hand-built, so nothing changes between turns: the thread already has it.
  expect(parseControls(await promptFor(s, 'and now?'))).toEqual([])
  await newChat(s.ext)
  const n = s.capture.bodies.length
  await ask(s.page, s.ext, 'and in a new chat?')
  await expect.poll(() => s.capture.bodies.length, { message: 'agent:run was not called' }).toBeGreaterThan(n)
  expect(parseControls(s.capture.lastPrompt()).map((c) => c.name).sort()).toEqual(before.map((c) => c.name).sort())
})

test('D3 write-back off keeps the sigma-action schema out of the preamble', async ({ page }) => {
  const s = await openMocked(page, { settings: { writeback: false } })
  expect(await promptFor(s, 'can you change a control?')).not.toContain('sigma-action')
})

test('D4 includeData puts a capped data block in the preamble; off omits it', async ({ page }, info) => {
  const on = await openMocked(page, { settings: { includeData: true, maxRows: 5 } })
  const prompt = await promptFor(on, 'summarise the data')
  await info.attach('prompt-on.txt', { body: prompt, contentType: 'text/plain' })
  test.skip(!/Data rows \(/.test(prompt), NO_ROWS)
  expect(prompt).toMatch(/Data rows \(/)
  expect(dataRows(prompt)).toBeGreaterThan(0)
  expect(dataRows(prompt)).toBeLessThanOrEqual(5)
})

test('D4b includeData off keeps data rows out of the preamble', async ({ page }) => {
  const s = await openMocked(page, { settings: { includeData: false } })
  expect(await promptFor(s, 'summarise the data')).not.toMatch(/Data rows \(/)
})

test('D5 the admin ceiling clamps a larger author maxRows', async ({ page }) => {
  await overrideCeiling(page, { allowSummaryData: true, maxSummaryRows: 3 })
  const s = await openMocked(page, { settings: { includeData: true, maxRows: 50 } })
  const prompt = await promptFor(s, 'summarise the data')
  test.skip(!/Data rows \(/.test(prompt), NO_ROWS)
  expect(prompt).toMatch(/capped to 3 rows/)
  expect(dataRows(prompt)).toBeLessThanOrEqual(3)
})

test('D5b a ceiling that disallows summary data removes it', async ({ page }) => {
  await overrideCeiling(page, { allowSummaryData: false })
  const s = await openMocked(page, { settings: { includeData: true, maxRows: 50 } })
  expect(await promptFor(s, 'summarise the data')).not.toMatch(/Data rows \(/)
})

test('D5c a ceiling that disallows write-back removes the schema', async ({ page }) => {
  await overrideCeiling(page, { allowWriteback: false })
  const s = await openMocked(page, { settings: { writeback: true } })
  expect(await promptFor(s, 'change a control')).not.toContain('sigma-action')
})
