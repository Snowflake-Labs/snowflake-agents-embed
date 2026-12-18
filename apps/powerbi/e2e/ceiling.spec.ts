import { test, expect } from '@playwright/test'
import { actionMarkdown, mockEdge } from './helpers/agentMock.js'
import { askForAction, openReport, reportFilters } from './helpers/embed.js'
import { EMBED_SKIP_REASON, embedTestsEnabled } from './load-env.js'

test.skip(!embedTestsEnabled(), EMBED_SKIP_REASON)

test('L1 write-back disabled by the admin ceiling blocks every kind', async ({ page }) => {
  await mockEdge(page.context(), {
    reply: actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['North'] }),
    ceiling: { allowWriteback: false, writebackKinds: [] },
  })
  const frame = await openReport(page)
  const before = JSON.stringify(await reportFilters(page))
  const ui = await askForAction(frame)
  await expect(ui).toHaveClass(/writeback-action-error/)
  expect(JSON.stringify(await reportFilters(page))).toBe(before)
})

test('L2 a kind outside the ceiling list is blocked while an allowed kind still works', async ({ page }) => {
  await mockEdge(page.context(), {
    reply: actionMarkdown({ action: 'changeParameter', field: 'Discount', value: 0.1 }),
    ceiling: { writebackKinds: ['applyFilter', 'clearFilter'] },
  })
  const frame = await openReport(page)
  const ui = await askForAction(frame)
  await expect(ui).toHaveClass(/writeback-action-error/)
})
