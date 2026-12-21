/**
 * H1 history and F1 feedback on the real extension build with /api/threads mocked (T1, every PR).
 * The harness build is snowflake-oauth, so perUserHistory is on and unmapped threads are listed.
 */
import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_AGENTS, harnessAsk, openHarness, type HarnessThread } from './harness.js'

const [SALES] = DEFAULT_AGENTS
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString()

const THREADS: HarnessThread[] = [
  { thread_id: 990_000_011, thread_name: 'Q3 regional sales', created_at: iso(30), updated_at: iso(30) },
  { thread_id: 990_000_012, thread_name: 'Late shipments by carrier', created_at: iso(90), updated_at: iso(90) },
  // Unnamed threads are never listed.
  { thread_id: 990_000_013, created_at: iso(120), updated_at: iso(120) },
]

const MESSAGES = {
  990_000_011: [
    { message_id: 1, role: 'user', created_on: Date.now() - 1_800_000, message_payload: { content: [{ type: 'text', text: 'What were Q3 sales by region?' }] } },
    { message_id: 2, role: 'assistant', created_on: Date.now() - 1_799_000, message_payload: { content: [{ type: 'text', text: 'Central led Q3 with 1.7M.' }] } },
  ],
}

async function openHistory(page: Page) {
  await page.getByRole('button', { name: 'History' }).click()
  const drawer = page.getByRole('dialog')
  await expect(drawer.locator('.history-list')).toBeVisible()
  return drawer
}

test.describe('H1 history', () => {
  test('lists named threads and opening one restores its messages', async ({ page }) => {
    const h = await openHarness(page, { threads: THREADS, threadMessages: MESSAGES })
    const drawer = await openHistory(page)
    const items = drawer.locator('.history-item')
    await expect(items).toHaveCount(2)
    await expect(items.first()).toContainText('Q3 regional sales')

    await drawer.getByRole('button', { name: 'Q3 regional sales' }).click()
    await expect.poll(() => h.callsTo('GET', '/api/threads/990000011').length).toBe(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.turn-user').first()).toContainText('What were Q3 sales by region?')
    await expect(page.locator('.turn-assistant').first()).toContainText('Central led Q3 with 1.7M.')
  })

  test('rename posts the new name and delete removes the thread', async ({ page }) => {
    const h = await openHarness(page, { threads: THREADS })
    const drawer = await openHistory(page)
    const item = drawer.locator('.history-item').filter({ hasText: 'Late shipments by carrier' })
    await item.hover()
    await item.getByTitle('Rename').click()
    const input = drawer.locator('input.history-rename-input')
    await input.fill('Carrier delays')
    await input.press('Enter')
    await expect(drawer.locator('.history-item').filter({ hasText: 'Carrier delays' })).toBeVisible()
    const rename = h.callsTo('POST', '/api/threads/990000012')
    expect(rename.at(-1)?.body).toEqual({ thread_name: 'Carrier delays' })

    const renamed = drawer.locator('.history-item').filter({ hasText: 'Carrier delays' })
    await renamed.hover()
    await renamed.getByTitle('Delete').click()
    await expect(drawer.locator('.history-item')).toHaveCount(1)
    expect(h.callsTo('DELETE', '/api/threads/990000012')).toHaveLength(1)
  })

  test('pin moves a thread into Pinned and archive hides it', async ({ page }) => {
    await openHarness(page, { threads: THREADS })
    const drawer = await openHistory(page)
    const item = drawer.locator('.history-item').filter({ hasText: 'Late shipments by carrier' })
    await item.hover()
    await item.getByRole('button', { name: 'Pin' }).click()
    await expect(drawer.locator('.history-group').first().locator('.history-group-label')).toHaveText('Pinned')
    await expect(drawer.locator('.history-group').first()).toContainText('Late shipments by carrier')

    await item.hover()
    await item.getByRole('button', { name: 'Archive' }).click()
    await expect(drawer.locator('.history-item')).toHaveCount(1)
    await drawer.getByLabel('Show archived').check()
    await expect(drawer.locator('.history-item')).toHaveCount(2)
  })

  test('search finds a thread by name and shows an empty state otherwise', async ({ page }) => {
    const h = await openHarness(page, { threads: THREADS, threadMessages: MESSAGES })
    const drawer = await openHistory(page)
    await drawer.getByRole('button', { name: 'Search' }).click()
    await page.keyboard.press('Escape')
    const box = page.getByLabel('Search conversations')
    await box.fill('regional')
    const result = page.locator('.search-result-item')
    await expect(result).toHaveCount(1)
    await expect(result).toContainText('Q3 regional sales')
    expect(h.callsTo('GET', '/api/threads/search').length).toBeGreaterThan(0)

    await box.fill('no such thread')
    await expect(page.locator('.search-empty')).toContainText('No conversations found')

    await box.fill('regional')
    await page.locator('.search-result-item').click()
    await expect(page.locator('.turn-assistant').first()).toContainText('Central led Q3 with 1.7M.')
  })

  test('a first message creates a thread that appears in history with a generated title', async ({ page }) => {
    const h = await openHarness(page)
    await harnessAsk(page, 'sales by region')
    await expect(page.locator('.turn-assistant').last()).toContainText('Hello from the harness.')
    expect(h.callsTo('POST', '/api/threads')).toHaveLength(1)
    await expect.poll(() => h.callsTo('POST', '/api/generate-title').length).toBeGreaterThan(0)
    const runBody = h.runBodies().at(-1)!
    expect(runBody.threadId ?? runBody.thread_id).toBe(990_000_100)
    expect(runBody.agentFqn).toBe(SALES.fqn)

    const drawer = await openHistory(page)
    await expect(drawer.locator('.history-item').filter({ hasText: 'Harness chat' })).toBeVisible()
  })
})

test.describe('F1 feedback', () => {
  for (const [label, positive, category] of [['Good response', true, 'Helpful'], ['Bad response', false, 'Incomplete']] as const) {
    test(`${label} sends categories and a comment`, async ({ page }) => {
      const h = await openHarness(page)
      await harnessAsk(page, 'sales by region')
      const turn = page.locator('.turn-assistant').last()
      await expect(turn).toHaveClass(/turn-status-done/)
      await turn.getByRole('button', { name: label }).click()
      const dialog = page.locator('.feedback-dialog[role=dialog]')
      await expect(dialog).toBeVisible()
      await dialog.getByLabel(category).check()
      await dialog.getByLabel('Feedback comment').fill('e2e harness comment')
      await dialog.locator('button.feedback-dialog-submit').click()
      await expect(turn.locator('.feedback-thanks')).toBeVisible()
      await expect(turn.getByRole('button', { name: label })).toHaveCount(0)

      const fb = h.callsTo('POST', '/api/feedback').at(-1)?.body as Record<string, unknown>
      expect(fb).toMatchObject({ agentFqn: SALES.fqn, positive, feedbackMessage: 'e2e harness comment' })
      expect(fb.categories).toEqual([category])
    })
  }
})
