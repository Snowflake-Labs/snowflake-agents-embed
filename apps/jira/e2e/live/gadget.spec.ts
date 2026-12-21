/**
 * Live dashboard gadget (@live, never on PRs): a throwaway dashboard (REST) gets the app's gadget (UI), whose edit
 * view saves a JQL over a throwaway SFAGT<run> project; the gadget's chat then answers about those issues.
 * The dashboard and project are deleted afterwards.
 * Run: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=setup --project=live-ui
 */
import { expect, test, type Frame, type Page } from '@playwright/test'
import { forgeChatFrame } from '../../../../e2e/shared/hosts/jira.js'
import { createIssue, createProject, deleteProject, rest, runProjectKey } from '../helpers/site.js'
import { skipOrFail } from '../helpers/gate.js'
import { liveSkipReason, siteUrl } from '../load-env.js'

const FORGE_FRAME = /^https:\/\/[^/]+\.cdn\.prod\.atlassian-dev\.net\//

test.describe.configure({ mode: 'serial' })

let project = ''
let dashboard = ''

test.beforeAll(async () => {
  skipOrFail(liveSkipReason())
  project = runProjectKey()
  await createProject(project, `Snowflake Agents e2e gadget ${project}`)
  await createIssue(project, 'e2e: payment retries')
  await createIssue(project, 'e2e: refund webhook')
  const { json } = await rest<{ id: string }>('POST', '/rest/api/3/dashboard', {
    name: `Snowflake Agents e2e ${project}`, description: 'Throwaway e2e dashboard', sharePermissions: [], editPermissions: [],
  })
  dashboard = json.id
})

test.afterAll(async () => {
  if (dashboard) await rest('DELETE', `/rest/api/3/dashboard/${encodeURIComponent(dashboard)}`, undefined, { expect: [404] })
  if (project) await deleteProject(project)
})

async function editFrame(page: Page, timeoutMs = 90_000): Promise<Frame> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    for (const f of page.frames()) {
      if (FORGE_FRAME.test(f.url()) && (await f.getByLabel(/JQL for the issues the agent sees/).isVisible().catch(() => false))) return f
    }
    if (Date.now() > deadline) throw new Error('no gadget edit view')
    await page.waitForTimeout(1000)
  }
}

test('@live G1 add the gadget, save a JQL in its edit view, and chat about the matching issues', async ({ page }) => {
  await page.goto(`${siteUrl()}/jira/dashboards/${dashboard}`, { waitUntil: 'domcontentloaded' })
  // Edit mode: the dashboard's Edit control is text, not a named button. The add-gadget panel opens with it.
  const search = page.getByPlaceholder('Search gadgets')
  if (!(await search.isVisible({ timeout: 30_000 }).catch(() => false))) {
    await page.getByText('Edit', { exact: true }).first().click()
    if (!(await search.isVisible({ timeout: 15_000 }).catch(() => false))) await page.getByRole('button', { name: /Add gadget/i }).first().click()
  }
  await search.fill('Snowflake Agent')
  // Forge names the gadget with its environment outside production, e.g. "Snowflake Agent (DEVELOPMENT)".
  await page.getByRole('button', { name: /^Add Snowflake Agent\b/ }).first().click()

  const edit = await editFrame(page)
  await edit.getByLabel(/JQL for the issues the agent sees/).fill(`project = ${project} ORDER BY created DESC`)
  await edit.getByRole('button', { name: 'Save' }).click()
  // Leave edit mode by reloading once the config is saved (edits auto-save); Jira collapses gadgets while editing.
  await expect(edit.getByLabel(/JQL for the issues the agent sees/)).toBeHidden({ timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(5000)
  // A send before /api/agents answers is lost (as on the panel), so wait for the chat to sign in first.
  const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
  await page.goto(`${siteUrl()}/jira/dashboards/${dashboard}`, { waitUntil: 'domcontentloaded' })

  const chat = await forgeChatFrame(page)
  await ready
  const box = chat.getByTestId('lexical-composer-input').or(chat.getByPlaceholder('Ask anything...')).first()
  await box.click()
  await box.fill('How many issues do you see, and what are their summaries?')
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  const turn = chat.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  await expect(turn).toContainText(/payment retries|refund webhook|2|two/i)
})
