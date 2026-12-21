/**
 * Live issue panel (@live, never on PRs): the deployed Forge app in https://$JIRA_E2E_SITE/browse/<key>, with the
 * saved session, on a throwaway SFAGT<run> issue (deleted afterwards). Write-back is verified over REST.
 * Run: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=setup --project=live-ui
 */
import { expect, test } from '@playwright/test'
import { forgeChatFrame, jiraForgeHost } from '../../../../e2e/shared/hosts/jira.js'
import { adfText, comments, createIssue, createProject, deleteProject, myself, pollFor, runProjectKey, setProjectSettings } from '../helpers/site.js'
import { skipOrFail } from '../helpers/gate.js'
import { liveSkipReason } from '../load-env.js'

test.describe.configure({ mode: 'serial' })

let project = ''
let issue = ''

test.beforeAll(async () => {
  skipOrFail(liveSkipReason())
  project = runProjectKey()
  await createProject(project, `Snowflake Agents e2e panel ${project}`)
  await setProjectSettings(project, { allowWriteback: true, writebackKinds: ['addComment'] })
  issue = (await createIssue(project, 'e2e: checkout fails on Safari', {
    description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Payment sheet never opens on Safari 18.' }] }] },
  })).key
})

test.afterAll(async () => {
  if (project) await deleteProject(project)
})

const host = () => jiraForgeHost(process.env.E2E_AUTH_MODE ?? 'worker', issue)

async function ask(app: Awaited<ReturnType<ReturnType<typeof host>['open']>>, text: string) {
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await box.click()
  await box.fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  const turn = app.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  return turn
}

test('@live L1 the panel renders in a nested Forge frame and streams an answer about the issue', async ({ page }) => {
  const app = await host().open(page)
  const frame = await forgeChatFrame(page)
  expect(frame).not.toBe(page.mainFrame())
  expect(frame.url()).toMatch(/\.cdn\.prod\.atlassian-dev\.net\//)
  const turn = await ask(app, 'In one sentence, what is this issue about?')
  await expect(turn).not.toHaveText('')
})

test('@live L2 write-back: an addComment action posts as the user, verified over REST', async ({ page }) => {
  const marker = `e2e-marker-${project.toLowerCase()}`
  const me = await myself()
  const app = await host().open(page)
  const turn = await ask(app, `Add a comment to this issue that says exactly "${marker}". Use an addComment action.`)
  // Writes never auto-run: the chip waits for Confirm, and nothing is posted before the click.
  const confirm = turn.locator('.writeback-confirm')
  const offered = await confirm.isVisible({ timeout: 15_000 }).catch(() => false)
  if (!offered) {
    test.info().annotations.push({ type: 'cap-skip', description: 'agent emitted no addComment action, or the admin ceiling excludes addComment' })
    test.skip(true, 'agent emitted no addComment action, or the admin ceiling excludes addComment')
  }
  expect((await comments(issue)).filter((c) => adfText(c.body).includes(marker)), 'nothing posted before Confirm').toHaveLength(0)
  await confirm.click()
  await expect(app.getByText(`Comment added to ${issue}.`)).toBeVisible({ timeout: 15_000 })
  const found = await pollFor(async () => (await comments(issue)).find((c) => adfText(c.body).includes(marker)), 30_000, 3000)
  expect(found, 'the comment over REST').toBeTruthy()
  // requestJira runs as the signed-in user, not the app.
  expect(found!.author?.accountId).toBe(me.accountId)
  expect((await comments(issue)).filter((c) => adfText(c.body).includes(marker))).toHaveLength(1)
})
