import { test, expect, type Page } from '@playwright/test'
import { actionMarkdown, mockEdge } from './helpers/agentMock.js'
import { askForAction, openReport, reportFilters, settled, visualFilters } from './helpers/embed.js'
import { EMBED_SKIP_REASON, embedTestsEnabled } from './load-env.js'

test.skip(!embedTestsEnabled(), EMBED_SKIP_REASON)

async function run(page: Page, action: Record<string, unknown>) {
  await mockEdge(page.context(), { reply: actionMarkdown(action) })
  const frame = await openReport(page)
  const ui = await askForAction(frame)
  return { frame, ui }
}

const confirm = async (ui: import('@playwright/test').Locator) => {
  await expect(ui).toHaveClass(/writeback-action-chip/)
  await ui.getByRole('button', { name: 'Confirm' }).click()
  return settled(ui)
}

test.describe('write-back', () => {
  test('W1 applyFilter applies a Region filter (case-insensitive match)', async ({ page }) => {
    const { ui } = await run(page, { action: 'applyFilter', field: 'Region', values: ['north'] })
    expect(await settled(ui)).toMatch(/Region/)
    await expect.poll(async () => JSON.stringify(await reportFilters(page))).toMatch(/North/)
  })

  test('W2 applyFilter with an unknown value lists the valid values', async ({ page }) => {
    const { ui } = await run(page, { action: 'applyFilter', field: 'Region', values: ['Atlantis'] })
    expect(await settled(ui)).toMatch(/North|South|East|West/)
  })

  test('W3 clearFilter removes the Region filter', async ({ page }) => {
    await mockEdge(page.context(), {
      reply: actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['North'] }) + '\n\n' +
        actionMarkdown({ action: 'clearFilter', field: 'Region' }),
    })
    const frame = await openReport(page)
    await askForAction(frame)
    await expect.poll(async () => JSON.stringify(await reportFilters(page))).not.toMatch(/"North"/)
  })

  test('W4 selectMarks always asks for confirmation, then cross-highlights', async ({ page }) => {
    const { ui } = await run(page, { action: 'selectMarks', field: 'Region', values: ['North'] })
    expect(await confirm(ui)).toMatch(/select|highlight/i)
  })

  test('W5 changeParameter always asks for confirmation', async ({ page }) => {
    const { ui } = await run(page, { action: 'changeParameter', field: 'Discount', value: 0.1 })
    expect(await confirm(ui)).toMatch(/Discount|parameter/i)
  })

  test('W6 openUrl is always confirmed and https only', async ({ page }) => {
    const { ui } = await run(page, { action: 'openUrl', url: 'https://example.com/' })
    await expect(ui).toHaveClass(/writeback-action-chip/)
  })

  test('W7 openUrl with a non-https URL is rejected', async ({ page }) => {
    const { ui } = await run(page, { action: 'openUrl', url: 'javascript:alert(1)' })
    await expect(ui).toHaveClass(/writeback-action-error/)
  })

  test('W8 Cancel leaves the visual filters untouched', async ({ page }) => {
    const { ui } = await run(page, { action: 'selectMarks', field: 'Region', values: ['North'] })
    const before = JSON.stringify(await visualFilters(page))
    await ui.getByRole('button', { name: 'Cancel' }).click()
    await expect(ui).not.toHaveClass(/writeback-action-chip/)
    expect(JSON.stringify(await visualFilters(page))).toBe(before)
  })
})
