/** W1-W8: jira-action fences, admin ceiling ∩ project settings, execution through requestJira as the user. Navigation auto-runs; writes wait for Confirm. */
import { expect, test, type Page } from '@playwright/test'
import { ISSUE, harnessAsk, lastTurnDone, openHarness, type HarnessOptions } from './harness.js'
import { actionMarkdown, sseBody } from './sse.js'

const COMMENT = `/rest/api/3/issue/${ISSUE}/comment`
const run = (action: Record<string, unknown>, extra: HarnessOptions = {}): HarnessOptions => ({ reply: actionMarkdown(action), ...extra })

const confirm = (page: Page) => page.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()

test('W1 addComment waits for Confirm, runs once and posts an ADF comment as the user', async ({ page }) => {
  const h = await openHarness(page, {
    reply: (n) => sseBody(n === 1 ? actionMarkdown({ action: 'addComment', body: 'Root cause: the Safari payment sheet.' }) : 'Anything else?'),
  })
  await harnessAsk(page, 'post the root cause as a comment')
  await lastTurnDone(page)
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(0)
  await confirm(page)
  await expect.poll(async () => (await h.jiraCalls('POST', COMMENT)).length).toBe(1)
  const [call] = await h.jiraCalls('POST', COMMENT)
  expect(call.body).toMatchObject({ body: { type: 'doc', version: 1 } })
  expect(JSON.stringify(call.body)).toContain('Root cause: the Safari payment sheet.')
  await expect(page.getByText(`Comment added to ${ISSUE}.`)).toBeVisible()

  // The prompt told the agent what it may do; a later turn does not re-run the first fence.
  expect(JSON.stringify(h.runBodies()[0])).toContain('[Jira actions]')
  expect(JSON.stringify(h.runBodies()[0])).toContain('- addComment:')
  await harnessAsk(page, 'thanks')
  await expect(page.locator('.turn-assistant').last()).toContainText('Anything else?', { timeout: 15_000 })
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(1)
})

test('W2 admin ceiling off: nothing executes and no actions hint is sent', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addComment', body: 'x' }, { ceiling: { allowWriteback: false } }))
  await harnessAsk(page, 'comment')
  await lastTurnDone(page)
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(0)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('[Jira actions]')
})

test('W3 nothing saved in the project settings: default-deny for every mutating kind', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addComment', body: 'x' }, { settings: null }))
  await harnessAsk(page, 'comment')
  await lastTurnDone(page)
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(0)
  const body = JSON.stringify(h.runBodies().at(-1))
  expect(body).not.toContain('- addComment:')
  expect(body).not.toContain('- updateFields:')
})

test('W4 the project allows it but the ceiling does not (and the reverse): not executed', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addComment', body: 'x' }, {
    ceiling: { allowWriteback: true, writebackKinds: ['updateFields'] },
    settings: { allowWriteback: true, writebackKinds: ['addComment'] },
  }))
  await harnessAsk(page, 'comment')
  await lastTurnDone(page)
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(0)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('- addComment:')
})

test('W5 project write-back switched off keeps its kinds from running', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addComment', body: 'x' }, { settings: { allowWriteback: false, writebackKinds: ['addComment'] } }))
  await harnessAsk(page, 'comment')
  await lastTurnDone(page)
  await page.waitForTimeout(500)
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(0)
})

test('W6 updateFields on a field outside the allowlist is refused locally', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'updateFields', fields: { customfield_10010: 'x' } }))
  await harnessAsk(page, 'set it')
  await lastTurnDone(page)
  await expect(page.getByText(/Not applied: "customfield_10010" can't be changed here/)).toBeVisible()
  expect(await h.jiraCalls('PUT', `/rest/api/3/issue/${ISSUE}`)).toHaveLength(0)
})

test('W7 Jira refusing the change is surfaced and not retried', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'addComment', body: 'x' }, {
    jira: { [`POST ${COMMENT}`]: { status: 403, body: { errorMessages: ['You do not have permission to comment.'] } } },
  }))
  await harnessAsk(page, 'comment')
  await lastTurnDone(page)
  await confirm(page)
  await expect(page.getByText(/Jira refused the change: You do not have permission to comment\./)).toBeVisible()
  expect(await h.jiraCalls('POST', COMMENT)).toHaveLength(1)
})

test('W8 navigation needs only the ceiling: openIssue runs with project write-back off', async ({ page }) => {
  const h = await openHarness(page, run({ action: 'openIssue', issueKey: 'SFAGT-9' }, { settings: null }))
  await harnessAsk(page, 'open SFAGT-9')
  await lastTurnDone(page)
  await expect.poll(async () => (await h.forgeCalls()).filter((c) => c.fn === 'open').map((c) => c.url)).toEqual(['/browse/SFAGT-9'])
})
