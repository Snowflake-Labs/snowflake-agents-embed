/**
 * U1-U7: core chat UX on the real extension build, all /api mocked (T1, every PR).
 */
import { expect, test } from '@playwright/test'
import { DEFAULT_AGENTS, harnessAsk, harnessComposer, installHarness, gotoHarness, openHarness } from './harness.js'
import { fixtureSse, frame, installSlowSse, slowSseState, sseCutAfterAnswer, sseError, textTurn } from './sse.js'

const [SALES, OPS] = DEFAULT_AGENTS

test('U1 agent picker lists agents and the chosen agent is sent with the run', async ({ page }) => {
  const h = await openHarness(page)
  const pill = page.locator('button.agent-pill')
  await expect(pill).toContainText(SALES.displayName)
  await pill.click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option')).toHaveCount(2)
  await expect(list.getByRole('option', { name: /Ops Agent/ })).toContainText('Shipping and returns')
  await list.getByRole('option', { name: /Ops Agent/ }).click()
  await expect(pill).toContainText(OPS.displayName)

  await harnessAsk(page, 'late shipments?')
  await expect(page.locator('.turn-assistant').last()).toContainText('Hello from the harness.')
  expect(h.runBodies().at(-1)?.agentFqn).toBe(OPS.fqn)
})

test('U2 starter questions render and clicking one sends it', async ({ page }) => {
  const q = 'What were total sales by region?'
  const h = await openHarness(page, { sampleQuestions: { [SALES.fqn]: [q, 'Top 5 customers'] } })
  const starters = page.locator('.starter-list button.starter-item')
  await expect(starters).toHaveCount(2)
  await page.getByRole('button', { name: q }).click()
  await expect(page.locator('.turn-user').last()).toContainText(q)
  await expect(page.locator('.turn-assistant').last()).toContainText('Hello from the harness.')
  expect(JSON.stringify(h.runBodies().at(-1)?.messages)).toContain(q)
})

test('U3 thinking and tool steps render and suggested queries are clickable', async ({ page }) => {
  const h = await openHarness(page, { reply: (n) => (n === 1 ? fixtureSse('chart') : textTurn('Follow-up answer.')) })
  await harnessAsk(page, 'sales by segment')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 15_000 })
  const steps = turn.locator('.thinking-steps')
  await expect(steps).toBeVisible()
  await expect(steps.locator('.steps-summary')).toHaveText(/Thought for|Thinking complete/)
  await steps.locator('button.steps-toggle').click()
  await expect(steps.locator('li.step').first()).toBeVisible()
  expect(await steps.locator('li.step.step-error').count()).toBe(0)

  const chip = turn.locator('.suggestions button.suggestion-chip').first()
  await expect(chip).toBeVisible()
  const text = (await chip.textContent())!.trim()
  await chip.click()
  await expect(page.locator('.turn-user').last()).toContainText(text)
  await expect(page.locator('.turn-assistant').last()).toContainText('Follow-up answer.')
  expect(h.runBodies()).toHaveLength(2)
})

test('U3b text streams progressively', async ({ page }) => {
  const words = Array.from({ length: 8 }, (_, i) => `word${i} `)
  await installHarness(page)
  await installSlowSse(page, {
    delayMs: 250,
    chunks: [
      ...words.map((w) => frame('response.text.delta', { content_index: 0, text: w })),
      frame('response', { role: 'assistant', content: [{ type: 'text', text: words.join('') }] }),
      frame('done', '[DONE]'),
    ],
  })
  await gotoHarness(page)
  await harnessAsk(page, 'stream please')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toContainText('word1')
  await expect(turn).toHaveClass(/turn-status-streaming/)
  expect(await turn.textContent()).not.toContain('word7')
  await expect(turn).toContainText('word7')
  await expect(turn).toHaveClass(/turn-status-done/)
})

test('U4 Stop ends a slow stream and the composer is usable again', async ({ page }) => {
  await installHarness(page)
  await installSlowSse(page, { delayMs: 100, chunks: Array.from({ length: 300 }, (_, i) => frame('response.text.delta', { content_index: 0, text: `t${i} ` })) })
  await gotoHarness(page)
  await harnessAsk(page, 'a long answer')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toContainText('t2')
  await page.locator('button.stop-btn').click()
  await expect(page.locator('button.stop-btn')).toHaveCount(0)
  await expect(turn).toContainText('This answer was interrupted')
  await expect.poll(async () => (await slowSseState(page)).aborted).toBeGreaterThan(0)
  await harnessComposer(page).fill('next')
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

// chat-core has no in-turn retry for a failed turn (ConversationTurn's onRetry is never wired and
// Regenerate only shows on done turns), so recovery is the user sending again.
test.describe('U5 errors show a translated message and the next send recovers', () => {
  const cases: Array<[string, (n: number) => string | { status: number; body: string }, RegExp]> = [
    ['HTTP 500', (n) => (n === 1 ? { status: 500, body: 'boom' } : textTurn('Recovered.')), /temporarily unavailable/],
    ['error frame', (n) => (n === 1 ? sseError('stream_stall', 'stalled') : textTurn('Recovered.')), /connection stalled/],
    ['agent_forbidden frame', (n) => (n === 1 ? sseError('agent_forbidden', 'no') : textTurn('Recovered.')), /do not have access/],
  ]
  for (const [name, reply, message] of cases) {
    test(name, async ({ page }) => {
      const h = await openHarness(page, { reply })
      await harnessAsk(page, `trigger ${name}`)
      await expect(page.locator('.turn-assistant').last()).toContainText(message)
      await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-error/)
      await harnessAsk(page, 'again')
      await expect(page.locator('.turn-assistant').last()).toContainText('Recovered.')
      expect(h.runBodies()).toHaveLength(2)
    })
  }

  test('HTTP 429 is retried automatically', async ({ page }) => {
    const h = await openHarness(page, { reply: (n) => (n === 1 ? { status: 429, body: 'slow down' } : textTurn('Recovered.')) })
    await harnessAsk(page, 'trigger 429')
    await expect(page.locator('.turn-assistant').last()).toContainText('Recovered.', { timeout: 20_000 })
    expect(h.runBodies()).toHaveLength(2)
  })

  test('401 asks the user to sign in again', async ({ page }) => {
    await openHarness(page, { reply: () => ({ status: 401, body: 'expired' }) })
    await harnessAsk(page, 'hello')
    await expect(page.getByText(/session has expired|sign in/i).first()).toBeVisible()
  })
})

test('U6 a stream cut after the full answer keeps the answer text', async ({ page }) => {
  const answer = 'Total sales were 2.3M across four regions.'
  await openHarness(page, { reply: () => sseCutAfterAnswer(answer) })
  await harnessAsk(page, 'total sales')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toContainText(answer)
  await expect(turn).not.toHaveClass(/turn-status-streaming/)
  // stream_cut_after_answer: an answer whose final text arrived ends as done, not interrupted.
  await expect(turn.locator('.turn-error')).toHaveCount(0)
})

test('U7 New chat resets the conversation', async ({ page }) => {
  await openHarness(page, { sampleQuestions: { [SALES.fqn]: ['Starter one'] } })
  await harnessAsk(page, 'first question')
  await expect(page.locator('.turn-assistant')).toHaveCount(1)
  // At the harness width (narrow breakpoint) the SideNav lives in the History drawer.
  await page.getByRole('button', { name: 'History' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'New chat' }).click()
  await expect(page.locator('.turn')).toHaveCount(0)
  await expect(page.locator('.empty-state')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Starter one' })).toBeVisible()
})
