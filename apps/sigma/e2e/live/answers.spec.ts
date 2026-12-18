/** Real agent plus LLM judge (@live). Structure is a hard assert; the judge is soft per question and hard on the suite average. */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { liveSkipReason, loadRepoEnv, workbookUrl } from '../load-env.js'
import { captureAgentRun, serveLocalDist } from '../helpers/agentMock.js'
import { ask, newChat, openWorkbook } from '../helpers/extension.js'
import { lastActionUi } from '../helpers/flow.js'
import { judge, judgeMin } from '../helpers/judge.js'

loadRepoEnv()

interface Q { id: string; ask: string; expect: { artifact?: 'chart' | 'table'; action?: string }; rubric: string }
const questions = JSON.parse(readFileSync(join(__dirname, 'questions.json'), 'utf8')) as Q[]
const runId = process.env.E2E_RUN_ID ?? Date.now().toString(36)
const scores: number[] = []

test.describe.configure({ mode: 'serial' })
test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

for (const q of questions) {
  test(`@live ${q.id}`, async ({ page }, info) => {
    await serveLocalDist(page)
    await captureAgentRun(page)
    const ext = await openWorkbook(page, workbookUrl())
    await newChat(ext)
    await ask(page, ext, `e2e-${runId} ${q.ask}`)
    const turn = ext.locator('.turn-assistant').last()
    await expect(turn).toHaveClass(/turn-status-done/, { timeout: 180_000 })
    await expect(turn.locator('.error-banner, .turn-error')).toHaveCount(0)

    if (q.expect.artifact) {
      // Whether the agent renders a chart or table varies run to run, so a missing artifact is reported, not failed.
      const sel = q.expect.artifact === 'chart' ? '.chart-artifact' : '.table-artifact'
      const shown = await turn.locator(sel).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)
      if (!shown) test.info().annotations.push({ type: 'artifact-missing', description: `${q.id}: no ${q.expect.artifact} rendered` })
    }
    if (q.expect.action) {
      // Write-back is default-deny and agent-dependent, so a missing action is reported, not failed.
      const shown = await lastActionUi(ext).first().waitFor({ state: 'visible', timeout: 60_000 }).then(() => true, () => false)
      if (!shown) test.info().annotations.push({ type: 'action-missing', description: `${q.id}: no ${q.expect.action} action rendered` })
    }

    const answer = (await turn.innerText()).trim()
    expect(answer.length).toBeGreaterThan(10)
    const verdict = await judge(q.ask, answer, q.rubric)
    await info.attach('judge.json', { body: JSON.stringify(verdict, null, 1), contentType: 'application/json' })
    if (verdict.skipped) {
      test.info().annotations.push({ type: 'judge-skipped', description: verdict.reason })
      return
    }
    scores.push(verdict.score)
    if (verdict.score < judgeMin()) test.info().annotations.push({ type: 'judge-low', description: `${verdict.score}: ${verdict.rationale}` })
  })
}

test('@live judge average meets the threshold', async () => {
  test.skip(scores.length === 0, 'judge-skipped for every question')
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length
  test.info().annotations.push({ type: 'judge-average', description: `${avg.toFixed(2)} over ${scores.length}` })
  expect(avg).toBeGreaterThanOrEqual(judgeMin())
})
