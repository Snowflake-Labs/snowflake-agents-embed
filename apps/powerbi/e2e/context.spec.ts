import { test, expect } from '@playwright/test'
import { actionMarkdown, mockEdge } from './helpers/agentMock.js'
import { ask, openReport } from './helpers/embed.js'
import { EMBED_SKIP_REASON, embedTestsEnabled } from './load-env.js'

test.skip(!embedTestsEnabled(), EMBED_SKIP_REASON)

test('C1 the first message carries the report context preamble', async ({ page }) => {
  const capture = await mockEdge(page.context())
  const frame = await openReport(page)
  await ask(frame, 'what am I looking at?')
  await expect.poll(() => capture.bodies.length).toBeGreaterThan(0)
  const prompt = capture.lastPrompt()
  expect(prompt).toContain('what am I looking at?')
  expect(prompt).toMatch(/Fields:/)
  expect(prompt).toMatch(/Region/)
})

test('C2 the preamble lists the powerbi-action kinds when write-back is allowed', async ({ page }) => {
  const capture = await mockEdge(page.context(), { reply: actionMarkdown({ action: 'clearFilter', field: 'Region' }) })
  const frame = await openReport(page)
  await ask(frame, 'hi')
  await expect.poll(() => capture.bodies.length).toBeGreaterThan(0)
  expect(capture.lastPrompt()).toContain('powerbi-action')
})

test('C3 summary rows are omitted when the ceiling denies summary data', async ({ page }) => {
  const capture = await mockEdge(page.context(), { ceiling: { allowSummaryData: false } })
  const frame = await openReport(page)
  await ask(frame, 'hi')
  await expect.poll(() => capture.bodies.length).toBeGreaterThan(0)
  expect(capture.lastPrompt()).not.toMatch(/^Region,/m)
})
