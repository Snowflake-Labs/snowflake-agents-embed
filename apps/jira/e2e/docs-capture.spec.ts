import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Frame, type Page } from '@playwright/test'
import { forgeChatFrame, openIssuePanel, revealInPage } from '../../../e2e/shared/hosts/jira.js'
import { gotoHarness, harnessAsk, installHarness, lastTurnDone, type HarnessOptions } from './harness/harness.js'
import { actionMarkdown, sseBody } from './harness/sse.js'
import { JIRA_AUTH_FILE, siteUrl } from './load-env.js'
import { assertKey, comments, createIssue, createProject, deleteProject, myself, pollFor, rest, runProjectKey, setProjectSettings } from './helpers/site.js'

// Regenerates docs/jira/images/*. Review every image before committing: names, emails and real hosts must not appear.
const OUT = resolve(process.cwd(), 'docs/jira/images')
mkdirSync(OUT, { recursive: true })
const shot = (name: string) => resolve(OUT, `${name}.png`)

async function harness(page: Page, opts: HarnessOptions): Promise<void> {
  await installHarness(page, opts)
  await gotoHarness(page)
}

const errorShot = (page: Page, name: string) => page.screenshot({ path: shot(name), clip: { x: 0, y: 0, width: 520, height: 420 } })

test.describe('error states @errors', () => {
  test('hidden email', async ({ page }) => {
    await harness(page, { remote: { status: 403, body: { error: 'x', reason: 'email-hidden' } } })
    await expect(page.getByText(/Your Jira email is hidden/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'jira-error-email-hidden')
  })

  test('installation not allowed', async ({ page }) => {
    await harness(page, { remote: { status: 403, body: { error: 'Forbidden' } } })
    await expect(page.getByText(/not allowed to use the agent/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'jira-error-installation')
  })

  test('write-back denied', async ({ page }) => {
    await harness(page, {
      reply: actionMarkdown({ action: 'transitionIssue', to: 'Done' }, 'Moving it to Done.'),
      ceiling: { allowWriteback: true, writebackKinds: ['addComment'] },
      settings: { allowWriteback: true, writebackKinds: ['addComment', 'transitionIssue'] },
    })
    await harnessAsk(page, 'Close this issue')
    await lastTurnDone(page)
    await expect(page.getByText(/not allowed/i).first()).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(800)
    await errorShot(page, 'jira-error-writeback-denied')
  })
})

/**
 * Mask the signed-in person's name, email and avatars at capture time. Jira's DOM is never touched: rewriting its
 * React-managed text re-renders the issue view and reloads the app's iframe.
 */
function masks(page: Page, who: { displayName?: string; emailAddress?: string }) {
  const out = []
  for (const f of page.frames()) {
    out.push(f.locator('[data-testid*="avatar" i], [class*="avatar" i], img[src*="avatar"]'))
    for (const w of [who.displayName, who.emailAddress]) if (w) out.push(f.getByText(w, { exact: false }))
  }
  return out
}

async function liveShot(page: Page, name: string, who: { displayName?: string; emailAddress?: string }, clip?: { x: number; y: number; width: number; height: number }) {
  // The chat greets the user by first name. That text is in the app's own frame, where editing it is safe.
  for (const f of page.frames()) {
    if (f !== page.mainFrame()) await f.locator('.empty-state-greeting-line').first().evaluate((el) => { el.textContent = 'Good afternoon' }, undefined, { timeout: 1000 }).catch(() => {})
  }
  await page.waitForTimeout(800)
  await page.screenshot({ path: shot(name), clip: clip ?? { x: 0, y: 56, width: 1400, height: 844 }, mask: masks(page, who), maskColor: '#DFE1E6' })
}

async function ask(frame: Frame, text: string) {
  const box = frame.getByTestId('lexical-composer-input').or(frame.getByPlaceholder('Ask anything...')).first()
  await box.click()
  await box.fill(text)
  await frame.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(frame.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 180_000 })
}

/** Scroll the Forge frame that hosts the chat into view (Jira lazily lays out panels below the fold). */
async function showFrame(page: Page, frame: Frame) {
  await (await frame.frameElement()).evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'center' }))
  await revealInPage(page, frame.locator('.turn-assistant').last().locator('.artifact').first()).catch(() => {})
  await page.waitForTimeout(1500)
}

test.describe('live site @live', () => {
  test.describe.configure({ mode: 'serial' })
  test.skip(!existsSync(JIRA_AUTH_FILE), 'no saved Jira session (apps/jira/e2e/save-session.sh)')
  let who: { displayName?: string; emailAddress?: string } = {}
  let project = ''
  let issue = ''
  let dashboard = ''

  test.beforeAll(async () => {
    who = await myself()
    project = runProjectKey()
    await createProject(project, 'Snowflake Agents demo')
    await setProjectSettings(project, { allowWriteback: true, writebackKinds: ['addComment', 'transitionIssue'] })
    issue = (await createIssue(project, 'Central region revenue dropped last quarter', {
      description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Revenue in the Central region fell compared with the previous quarter. Find out which categories drove it.' }] }] },
    })).key
    assertKey(issue)
  })

  test.afterAll(async () => {
    if (dashboard) await rest('DELETE', `/rest/api/3/dashboard/${encodeURIComponent(dashboard)}`, undefined, { expect: [404] })
    if (project) await deleteProject(project)
  })

  test('issue panel answer', async ({ page }) => {
    const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
    await page.goto(`${siteUrl()}/browse/${issue}`, { waitUntil: 'domcontentloaded' })
    await openIssuePanel(page)
    const frame = await forgeChatFrame(page)
    await ready
    await ask(frame, 'Which product categories drove the Central region revenue drop last quarter? Show it as a bar chart.')
    await showFrame(page, frame)
    await expect(frame.locator('.chart-artifact svg, .chart-artifact canvas').first()).toBeVisible({ timeout: 30_000 }).catch(() => {})
    await page.waitForTimeout(2000)
    // Start the shot at the question, so the answer text and the chart below it are both in view.
    await frame.locator('.turn-user').last().evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'start' }))
    await liveShot(page, 'jira-issue-panel', who)
  })

  test('write-back applied', async ({ page }) => {
    // The agent's wording varies, so its reply is fixed here; the action chip then writes the comment for real (as the user).
    const edge = (process.env.EDGE_PUBLIC_URL ?? '').replace(/\/$/, '')
    test.skip(!edge, 'needs EDGE_PUBLIC_URL')
    const text = 'The Central region fell 6% quarter on quarter, driven mostly by Technology.'
    await page.route(`${edge}/api/agent/run`, (r) =>
      r.fulfill({ status: 200, contentType: 'text/event-stream', headers: { 'Access-Control-Allow-Origin': r.request().headers()['origin'] ?? '*' }, body: sseBody(actionMarkdown({ action: 'addComment', body: text }, 'Adding that summary as a comment on this issue.')) }))
    const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
    await page.goto(`${siteUrl()}/browse/${issue}`, { waitUntil: 'domcontentloaded' })
    await openIssuePanel(page)
    const frame = await forgeChatFrame(page)
    await ready
    await ask(frame, 'Add a comment summarising the Central region drop.')
    await expect(frame.getByText(`Comment added to ${issue}.`)).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await comments(issue)).some((c) => JSON.stringify(c.body).includes('Central region fell 6%')), { timeout: 30_000 }).toBe(true)
    await (await frame.frameElement()).evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'center' }))
    await frame.getByText(`Comment added to ${issue}.`).evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(1500)
    await liveShot(page, 'jira-writeback-applied', who)
  })

  test('comment bot reply', async ({ page }) => {
    const me = who as { accountId?: string }
    await rest('POST', `/rest/api/3/issue/${issue}/comment`, {
      body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: '/snowflake what were total sales by region in 2023?' }] }] },
    })
    const asked = Date.now() - 5000
    const reply = await pollFor(async () => (await comments(issue)).find((c) => c.author?.accountId !== me.accountId && Date.parse(c.created ?? '') >= asked), 180_000)
    expect(reply, 'the app replied').toBeTruthy()
    await page.goto(`${siteUrl()}/browse/${issue}`, { waitUntil: 'domcontentloaded' })
    // Newest first: start the shot at the app's reply (its author is the app), with the question below it.
    const author = page.getByText('Snowflake Agents for Jira (Unofficial)', { exact: true }).first()
    await author.waitFor({ timeout: 60_000 })
    await author.evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'start' }))
    await page.mouse.move(700, 450)
    await page.mouse.wheel(0, -90)
    await page.waitForTimeout(3000)
    await liveShot(page, 'jira-bot-reply', who)
  })

  test('project settings page', async ({ page }) => {
    const appId = (process.env.JIRA_FORGE_APP_ARI ?? '').split('/').pop()
    const envId = process.env.JIRA_FORGE_ENVIRONMENT_ID
    test.skip(!appId || !envId, 'needs JIRA_FORGE_APP_ARI and JIRA_FORGE_ENVIRONMENT_ID')
    await page.goto(`${siteUrl()}/jira/software/c/projects/${project}/settings/apps/${appId}/${envId}`, { waitUntil: 'domcontentloaded' })
    const deadline = Date.now() + 60_000
    let frame: Frame | undefined
    while (!frame && Date.now() < deadline) {
      for (const f of page.frames()) if (await f.getByText('Let the agent change Jira in this project').isVisible().catch(() => false)) frame = f
      if (!frame) await page.waitForTimeout(1000)
    }
    expect(frame, 'the settings page frame').toBeTruthy()
    await liveShot(page, 'jira-project-settings', who)
  })

  test('dashboard gadget', async ({ page }) => {
    dashboard = (await rest<{ id: string }>('POST', '/rest/api/3/dashboard', { name: `Snowflake Agents ${project}`, sharePermissions: [], editPermissions: [] })).json.id
    await page.goto(`${siteUrl()}/jira/dashboards/${dashboard}`, { waitUntil: 'domcontentloaded' })
    const search = page.getByPlaceholder('Search gadgets')
    if (!(await search.isVisible({ timeout: 30_000 }).catch(() => false))) await page.getByText('Edit', { exact: true }).first().click()
    await search.fill('Snowflake Agent')
    await page.getByRole('button', { name: /^Add Snowflake Agent\b/ }).first().click()
    let edit: Frame | undefined
    for (let i = 0; i < 60 && !edit; i++) {
      for (const f of page.frames()) if (await f.getByLabel(/JQL for the issues the agent sees/).isVisible().catch(() => false)) edit = f
      if (!edit) await page.waitForTimeout(1000)
    }
    await edit!.getByLabel(/JQL for the issues the agent sees/).fill(`project = ${project} ORDER BY created DESC`)
    await edit!.getByRole('button', { name: 'Save' }).click()
    await page.waitForTimeout(6000)
    const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
    await page.goto(`${siteUrl()}/jira/dashboards/${dashboard}`, { waitUntil: 'domcontentloaded' })
    const chat = await forgeChatFrame(page)
    await ready
    await ask(chat, 'In two sentences, what themes do the issue summaries on this dashboard share? Do not name any people.')
    await showFrame(page, chat)
    await chat.locator('.turn-user').last().evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(1000)
    await liveShot(page, 'jira-gadget', who)
  })

  test('JSM portal', async ({ page }) => {
    const { json } = await rest<{ values?: Array<{ id: string; projectKey: string }> }>('GET', '/rest/servicedeskapi/servicedesk', undefined, { scope: 'jsm' })
    const desk = json.values?.find((d) => d.projectKey.startsWith('SFJSM'))
    test.skip(!desk, 'no SFJSM* service desk on the JSM site')
    const types = await rest<{ values?: Array<{ id: string }> }>('GET', `/rest/servicedeskapi/servicedesk/${desk!.id}/requesttype`, undefined, { scope: 'jsm' })
    const created = await rest<{ issueKey: string }>('POST', '/rest/servicedeskapi/request', {
      serviceDeskId: desk!.id,
      requestTypeId: types.json.values?.[0]?.id,
      requestFieldValues: { summary: 'Regional sales dashboard missing December 2023', description: 'The December 2023 column is empty on the regional sales dashboard.' },
    }, { scope: 'jsm' })
    const request = created.json.issueKey
    assertKey(request, 'jsm')
    try {
      const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
      await page.goto(`${siteUrl('jsm')}/servicedesk/customer/portal/${desk!.id}/${encodeURIComponent(request)}`, { waitUntil: 'domcontentloaded' })
      const chat = await forgeChatFrame(page, 120_000, 'jsm')
      await ready
      await ask(chat, 'What were total sales by region in December 2023?')
      await showFrame(page, chat)
      await liveShot(page, 'jira-portal', who, { x: 0, y: 0, width: 1400, height: 900 })
    } finally {
      await rest('DELETE', `/rest/api/3/issue/${encodeURIComponent(request)}`, undefined, { scope: 'jsm', expect: [404] })
    }
  })
})
