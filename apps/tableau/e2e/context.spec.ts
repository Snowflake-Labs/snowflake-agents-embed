import { test, expect } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'
import { ask } from './helpers/extension.js'
import { openMocked, type Session } from './helpers/flow.js'
import { overrideCeiling } from './helpers/agentMock.js'

loadRepoEnv()

// What the extension tells the agent: capture /api/agent/run bodies (canned reply, no LLM).

/** Ask and return the context preamble text of that request. */
async function promptFor(s: Session, question: string): Promise<string> {
  const n = s.capture.bodies.length
  await ask(s.page, s.ext, question)
  await expect.poll(() => s.capture.bodies.length, { message: 'agent:run was not called' }).toBeGreaterThan(n)
  await expect(s.ext.locator('.turn-assistant').nth(n)).toContainText('Noted.')
  return s.capture.lastPrompt()
}

test('D1 preamble lists the Overview filters and filterable fields, plus the write-back schema', async ({ page }, info) => {
  const s = await openMocked(page)
  await info.attach('filters.json', { body: JSON.stringify(await s.d.filters(), null, 1), contentType: 'application/json' })
  await info.attach('params.json', { body: JSON.stringify(await s.d.params(), null, 1), contentType: 'application/json' })
  const prompt = await promptFor(s, 'what am I looking at?')
  await info.attach('prompt.txt', { body: prompt, contentType: 'text/plain' })
  // getFiltersAsync hides the Order Date range and global Region filters, so the fields line carries them.
  expect(prompt).toMatch(/Filterable fields: [^.]*Order Date \(date, range\)/)
  expect(prompt).toMatch(/Filterable fields: [^.]*\bRegion\b/)
  expect(prompt).not.toMatch(/Action \(/)
  expect(prompt).toContain('tableau-action')
  expect(prompt).toMatch(/"range"/)
})

test('D2 a user filter change shows in the next preamble', async ({ page }) => {
  const s = await openMocked(page)
  const sheets = await s.d.sheetNames()
  const sheet = sheets.find((n) => n === 'Sale Map') ?? sheets[0]
  await s.d.applyCategoricalAsUser(sheet, 'Region', ['South'])
  await expect.poll(async () => (await s.d.filters()).some((f) => f.fieldName === 'Region' && f.values?.join() === 'South')).toBe(true)
  await expect.poll(() => promptFor(s, 'and now?'), { intervals: [1_000, 2_000, 4_000] }).toMatch(/Region = South/)
})

test('D3 includeSelections lists selected marks', async ({ page }) => {
  const s = await openMocked(page, { settings: { includeSelections: true } })
  await s.d.selectAsUser('Sale Map', 'Country/Region', ['United Kingdom'])
  await expect.poll(async () => (await s.d.selectedMarks('Sale Map')).length).toBeGreaterThan(0)
  await expect.poll(() => promptFor(s, 'about my selection'), { intervals: [1_000, 2_000, 4_000] })
    .toMatch(/Selected marks: [^.]*Sale Map: [^.]*United Kingdom/)
})

test('D3b selections stay out of the preamble when includeSelections is off', async ({ page }) => {
  const s = await openMocked(page, { settings: { includeSelections: false } })
  await s.d.selectAsUser('Sale Map', 'Country/Region', ['United Kingdom'])
  expect(await promptFor(s, 'about my selection')).not.toMatch(/Selected marks:/)
})

test('D4 a parameter change shows in the preamble', async ({ page }) => {
  const s = await openMocked(page)
  const p = (await s.d.params()).find((x) => x.name !== 'TableauServerUsername' && x.allowableType === 'list' && (x.allowable?.length ?? 0) > 1)
  test.skip(!p, 'no list parameter on the Overview')
  const other = p!.allowable!.find((v) => v !== String(p!.value))!
  await s.d.changeParamAsUser(p!.name, other)
  const shown = (await s.d.params()).find((x) => x.name === p!.name)!.formatted
  await expect.poll(() => promptFor(s, 'and the parameter?'), { intervals: [1_000, 2_000, 4_000] })
    .toContain(`${p!.name} = ${shown}`)
})

// The cap is per worksheet; tables are joined by single newlines, so split on each header line.
function summaryTableRows(prompt: string): number[] {
  // The last table is followed directly by the write-back instruction line, so cut each block there.
  return prompt
    .split(/^Summary data \([^)]*\):\n/m)
    .slice(1)
    .map((block) => block.split(/\n\s*\n|\nWhen the user asks/)[0].trim().split('\n').length - 1)
}
function summaryCsvRows(prompt: string): number {
  return Math.max(0, ...summaryTableRows(prompt))
}

test('D5 includeSummaryData puts a capped CSV in the preamble; off omits it', async ({ page }, info) => {
  const on = await openMocked(page, { settings: { includeSummaryData: true, maxSummaryRows: 5 } })
  const prompt = await promptFor(on, 'summarise the data')
  await info.attach('prompt-on.txt', { body: prompt, contentType: 'text/plain' })
  expect(prompt).toMatch(/Summary data \(/)
  expect(summaryCsvRows(prompt)).toBeGreaterThan(0)
  expect(summaryCsvRows(prompt)).toBeLessThanOrEqual(5)
})

test('D5b includeSummaryData off keeps summary data out of the preamble', async ({ page }) => {
  const s = await openMocked(page, { settings: { includeSummaryData: false } })
  expect(await promptFor(s, 'summarise the data')).not.toMatch(/Summary data \(/)
})

test('D6 the admin ceiling clamps a larger author maxSummaryRows', async ({ page }) => {
  await overrideCeiling(page, { allowSummaryData: true, maxSummaryRows: 3 })
  const s = await openMocked(page, { settings: { includeSummaryData: true, maxSummaryRows: 50 } })
  const prompt = await promptFor(s, 'summarise the data')
  expect(prompt).toMatch(/capped to 3 rows/)
  expect(summaryCsvRows(prompt)).toBeLessThanOrEqual(3)
})

test('D6b a ceiling that disallows summary data removes it', async ({ page }) => {
  await overrideCeiling(page, { allowSummaryData: false })
  const s = await openMocked(page, { settings: { includeSummaryData: true, maxSummaryRows: 50 } })
  expect(await promptFor(s, 'summarise the data')).not.toMatch(/Summary data \(/)
})
