/** H1-H5: the production visual bundle in the Power BI sandbox (Origin: null) with a fake visual host and a mocked edge. */
import { expect, test } from '@playwright/test'
import { THREAD_ID, ask, composer, openHarness, waitDone } from './harness.js'

test('H1 chat answers through the mocked edge from the sandbox, with the report context preamble', async ({ page }) => {
  const h = await openHarness(page)
  await ask(h.app, 'what am I looking at?')
  await waitDone(h.app)
  await expect(h.app.locator('.turn-assistant').last()).toContainText('Hello from the harness.')

  const run = h.callsTo('POST', '/api/agent/run')
  expect(run).toHaveLength(1)
  // The sandbox has an opaque origin; the edge sees Origin: null and gates on the edge session alone.
  expect(run[0].headers.origin).toBe('null')
  expect(run[0].headers['x-edge-session']).toBe('harness-edge-session-1')
  expect(run[0].headers.authorization).toBeUndefined()
  const prompt = h.lastPrompt()
  expect(prompt).toContain('what am I looking at?')
  expect(prompt).toContain('Context — the user is viewing a Power BI report. Fields: Region (text); Order Date (date, range); Revenue (numeric, not filterable); Growth Rate (numeric, parameter).')
  expect(prompt).toContain('Semantic model tables in use: Sales (columns: Region, Order Date; measures: Revenue); Growth (columns: Growth Rate).')
  expect(await h.hostCalls('renderingFailed')).toHaveLength(0)
})

test('H2 the thread id is saved into the report, and a reload with it reopens the thread', async ({ page }) => {
  const h = await openHarness(page)
  await ask(h.app, 'hi')
  await waitDone(h.app)
  await expect.poll(async () => (await h.hostCalls('persistProperties')).map((c) => c.args[0])).toContainEqual({
    merge: [{ objectName: 'state', selector: null, properties: { threadId: THREAD_ID } }],
  })

  // A bookmark or reload brings the saved value back in dataView.metadata.objects.
  const messages = {
    [THREAD_ID]: [
      { message_id: 1, role: 'user', created_on: Date.now() - 60_000, message_payload: { content: [{ type: 'text', text: 'hi' }] } },
      { message_id: 2, role: 'assistant', created_on: Date.now() - 59_000, message_payload: { content: [{ type: 'text', text: 'West leads revenue this quarter.' }] } },
    ],
  }
  const h2 = await openHarness(await page.context().newPage(), { objects: { state: { threadId: THREAD_ID } }, threadMessages: messages })
  await expect(h2.app.locator('.turn-assistant').first()).toContainText('West leads revenue this quarter.')
  expect(h2.callsTo('GET', `/api/threads/${THREAD_ID}`).length).toBeGreaterThan(0)
})

test('H3 filters other visuals apply to this one reach the next prompt', async ({ page }) => {
  const h = await openHarness(page)
  await h.update({
    jsonFilters: [{ $schema: 'http://powerbi.com/product/schema#basic', target: { table: 'Sales', column: 'Region' }, operator: 'In', values: ['West'], filterType: 1 }],
  })
  await ask(h.app, 'summarize')
  await waitDone(h.app)
  expect(h.lastPrompt()).toContain('Filters: Sales.Region = West.')
})

test('H4 a report selection offers "Ask about this selection", which drafts a question', async ({ page }) => {
  const h = await openHarness(page)
  const chip = h.app.getByRole('button', { name: 'Ask about this selection' })
  await expect(chip).toHaveCount(0)
  await h.select(2)
  await chip.click()
  await expect(composer(h.app)).toHaveValue('Tell me about the 2 marks I have selected in this report, and what stands out.')
})

test('H5 summary rows follow the author setting and the admin ceiling', async ({ page }) => {
  const objects = { context: { includeSummaryData: true } }
  const h = await openHarness(page, { objects })
  await ask(h.app, 'what is in the data?')
  await waitDone(h.app)
  expect(h.lastPrompt()).toContain('Data rows (3, capped to 100 rows):\nRegion,Order Date,Revenue,Growth Rate\nWest,2021-01-05,10,0.05')

  const denied = await openHarness(await page.context().newPage(), { objects, ceiling: { allowSummaryData: false } })
  await ask(denied.app, 'what is in the data?')
  await waitDone(denied.app)
  expect(denied.lastPrompt()).toContain('Fields: Region (text)')
  expect(denied.lastPrompt()).not.toContain('Data rows')
})
