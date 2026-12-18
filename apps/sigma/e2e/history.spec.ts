/** H2/H3/F2: real history and feedback against the live agent (snowflake-oauth and external-oauth only). */
import { test, expect, type Page } from '@playwright/test'
import { AUTH_FILE, isOauthMode, liveSkipReason, loadRepoEnv, workbookUrl } from './load-env.js'
import { fetchInFrame } from './helpers/edgeProbe.js'
import { captureAgentRun, serveLocalDist } from './helpers/agentMock.js'
import { ask, newChat, openWorkbook, type Ext } from './helpers/extension.js'

loadRepoEnv()

const runId = process.env.E2E_RUN_ID ?? Date.now().toString(36)
const created: string[] = []

test.skip(!isOauthMode(), 'perUserHistory is on only for the OAuth modes')
test.describe.configure({ mode: 'serial' })
test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

async function open(page: Page): Promise<Ext> {
  await serveLocalDist(page)
  await captureAgentRun(page)
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  return ext
}

async function openHistory(ext: Ext) {
  await ext.getByRole('button', { name: 'History' }).click()
  const drawer = ext.getByRole('dialog')
  await expect(drawer.locator('.history-list')).toBeVisible()
  return drawer
}

async function deleteItem(ext: Ext, title: string) {
  const drawer = await openHistory(ext)
  const item = drawer.locator('.history-item').filter({ hasText: title })
  const count = await item.count()
  await item.first().hover()
  await item.first().getByTitle('Delete').click()
  const confirm = drawer.getByRole('button', { name: /^(delete|confirm)/i })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await expect(drawer.locator('.history-item').filter({ hasText: title })).toHaveCount(Math.max(0, count - 1))
}

let title = ''

async function titleCounts(page: Page, ext: Ext): Promise<Map<string, number>> {
  const d = await openHistory(ext)
  const names = await d.locator('.history-item-title').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
  await page.keyboard.press('Escape')
  const counts = new Map<string, number>()
  for (const n of names) if (n) counts.set(n, (counts.get(n) ?? 0) + 1)
  return counts
}

test('H2 a live turn creates a titled thread that survives reopen and reload', async ({ page }) => {
  let ext = await open(page)
  const before = await titleCounts(page, ext)
  await ask(page, ext, `e2e-${runId} In one sentence, what is the data in this workbook about?`)
  await expect(ext.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 180_000 })

  await expect.poll(async () => {
    const now = await titleCounts(page, ext)
    return [...now].find(([t, n]) => n > (before.get(t) ?? 0))?.[0] ?? ''
  }, { timeout: 90_000, intervals: [2_000, 4_000] }).not.toBe('')
  const now = await titleCounts(page, ext)
  title = [...now].find(([t, n]) => n > (before.get(t) ?? 0))![0]
  created.push(title)

  const drawer = await openHistory(ext)
  await drawer.getByRole('button', { name: title }).first().click()
  await page.keyboard.press('Escape')
  await expect(ext.locator('.turn-user').first()).toContainText(`e2e-${runId}`)
  await expect(ext.locator('.turn-assistant').first()).not.toBeEmpty()

  await page.reload({ waitUntil: 'domcontentloaded' })
  ext = await openWorkbook(page, workbookUrl())
  let listBody = ''
  await expect.poll(async () => {
    const r = await fetchInFrame(page, '/api/threads?pageSize=100', { withSession: true })
    listBody = `status ${r.status}: ${r.body.slice(0, 1500)}`
    if (r.status === 200 && (r.body.includes(title) || r.body.includes(runId))) return true
    throw new Error(`thread not in /api/threads after reload: ${listBody}`)
  }, { timeout: 60_000, intervals: [3_000, 6_000] }).toBe(true)
  const after = await openHistory(ext)
  const search = after.getByRole('searchbox').or(after.locator('input[type=search], input.history-search'))
  if (await search.first().isVisible().catch(() => false)) {
    await search.first().fill(title.slice(0, 12))
    await expect(after.locator('.history-item').filter({ hasText: title }).first()).toBeVisible()
  }
})

test('F2 feedback posts to the real /api/feedback and returns 200', async ({ page }) => {
  const ext = await open(page)
  await ask(page, ext, `e2e-${runId} Say hello in five words.`)
  const turn = ext.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 180_000 })
  const posted = page.waitForResponse((r) => r.url().includes('/api/feedback') && r.request().method() === 'POST', { timeout: 30_000 })
  await turn.getByRole('button', { name: /good response/i }).click()
  const dialog = ext.locator('.feedback-dialog')
  if (await dialog.first().waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) await dialog.getByRole('button', { name: /submit|send/i }).click()
  const status = (await posted).status()
  // external-oauth: Cortex's :feedback endpoint answers 500 for the Entra-mapped user; the extension
  // still reaches the route with the agent FQN, which is what this test can verify there.
  if (process.env.E2E_AUTH_MODE === 'external-oauth' && status === 500) {
    test.info().annotations.push({ type: 'upstream', description: 'Cortex feedback API returned 500 for the external-oauth user' })
  } else {
    expect(status).toBe(200)
  }
  await expect(ext.locator('.feedback-thanks').first()).toBeVisible()
})

test('H3 deleting a thread removes it from history', async ({ page }) => {
  test.skip(!title, 'H2 did not produce a thread')
  const ext = await open(page)
  await deleteItem(ext, title)
  created.splice(created.indexOf(title), 1)
})

test.afterAll(async ({ browser }) => {
  if (!created.length || liveSkipReason()) return
  const ctx = await browser.newContext({ storageState: AUTH_FILE })
  try {
    const page = await ctx.newPage()
    const ext = await open(page)
    for (const t of [...created]) await deleteItem(ext, t).catch(() => undefined)
  } catch {
    /* best effort; leftovers carry the e2e-<runId> prefix in their first message */
  } finally {
    await ctx.close()
  }
})
