/** P1-P6: the project settings page, the gadget edit view and the JSM customer portal. */
import { expect, test } from '@playwright/test'
import { ISSUE, REQUEST, SETTINGS_PATH, harnessAsk, installHarness, gotoHarness, lastTurnDone, openHarness, DEFAULT_AGENTS } from './harness.js'
import { actionMarkdown } from './sse.js'

test('P1 project settings: write-back starts off, and Save writes the project property', async ({ page }) => {
  const h = await installHarness(page, { surface: 'settings', settings: null })
  await gotoHarness(page)
  const toggle = page.getByLabel('Let the agent change Jira in this project')
  await expect(toggle).toBeEnabled({ timeout: 20_000 })
  await expect(toggle).not.toBeChecked()
  await expect(page.getByLabel('Add comments to the current issue')).toBeDisabled()
  await toggle.check()
  await page.getByLabel('Add comments to the current issue').check()
  await page.getByRole('textbox').fill('E2E_DB.AGENTS.JIRA_AGENT')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  const put = await h.jiraCalls('PUT', SETTINGS_PATH)
  expect(put).toHaveLength(1)
  expect(put[0].body).toEqual({ allowWriteback: true, writebackKinds: ['addComment'], agentFqn: 'E2E_DB.AGENTS.JIRA_AGENT' })
  // The settings page has no endpoint resolver in the manifest: it must not mint an edge session.
  expect((await h.forgeCalls()).filter((c) => c.fn === 'invokeRemote')).toHaveLength(0)
})

test('P2 project settings: a non-admin is told why the save failed; a bad FQN cannot be saved', async ({ page }) => {
  await installHarness(page, { surface: 'settings', jira: { [`PUT ${SETTINGS_PATH}`]: { status: 403, body: { errorMessages: ['forbidden'] } } } })
  await gotoHarness(page)
  const save = page.getByRole('button', { name: 'Save' })
  await expect(save).toBeEnabled({ timeout: 20_000 })
  await page.getByRole('textbox').fill('not-an-fqn')
  await expect(save).toBeDisabled()
  await page.getByRole('textbox').fill('')
  await save.click()
  await expect(page.getByText('Only project admins can change these settings.')).toBeVisible()
})

test('P3 gadget edit view: Save submits the JQL and agent through view.submit', async ({ page }) => {
  const h = await installHarness(page, { surface: 'gadget-edit' })
  await gotoHarness(page)
  const jql = page.getByLabel(/JQL for the issues the agent sees/)
  await expect(jql).toHaveValue('project = SFAGT', { timeout: 20_000 })
  await jql.fill('project = SFAGT AND priority = High')
  const agent = page.getByLabel(/Cortex Agent/)
  await agent.fill('bad')
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
  await agent.fill('E2E_DB.AGENTS.OPS_AGENT')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(async () => (await h.forgeCalls()).filter((c) => c.fn === 'submit').map((c) => c.body))
    .toEqual([{ jql: 'project = SFAGT AND priority = High', agentFqn: 'E2E_DB.AGENTS.OPS_AGENT' }])
  expect((await h.forgeCalls()).filter((c) => c.fn === 'invokeRemote')).toHaveLength(0)
})

test('P4 portal: mints a portal session, reads the request through the JSM API, ignores project settings', async ({ page }) => {
  const portalAgent = { fqn: 'E2E_DB.AGENTS.PORTAL_AGENT', displayName: 'Portal Agent' }
  const h = await openHarness(page, { surface: 'portal', agents: [...DEFAULT_AGENTS, portalAgent], config: { portalAgentFqn: portalAgent.fqn } })
  const remote = (await h.forgeCalls()).filter((c) => c.fn === 'invokeRemote')
  expect(remote).toHaveLength(1)
  expect(remote[0]).toMatchObject({ path: '/session/forge', body: { surface: 'portal' } })
  expect(await h.jiraCalls('GET', `/rest/servicedeskapi/request/${REQUEST}`)).toHaveLength(1)
  expect(await h.jiraCalls('GET', /\/properties\//)).toHaveLength(0)
  expect(await h.jiraCalls('GET', /^\/rest\/api\/3\/issue\//)).toHaveLength(0)

  await harnessAsk(page, 'any update?')
  await lastTurnDone(page)
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).toContain('Surface: portal')
  expect(raw).toContain(`Issue: ${REQUEST} | VPN drops every hour`)
  expect(raw).toContain(portalAgent.fqn)
})

test('P5 portal: only addComment runs, and only on the request through /rest/servicedeskapi', async ({ page }) => {
  const h = await openHarness(page, {
    surface: 'portal',
    reply: actionMarkdown([
      { action: 'addComment', body: 'Thanks, we are on it.' },
      { action: 'updateFields', fields: { summary: 'Escalated' } },
      { action: 'transitionIssue', to: 'Done' },
    ]),
  })
  await harnessAsk(page, 'reply and close it')
  await lastTurnDone(page)
  await page.locator('.writeback-action-chip', { hasText: 'addComment' }).getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await h.jiraCalls('POST', `/rest/servicedeskapi/request/${REQUEST}/comment`)).length).toBe(1)
  const [comment] = await h.jiraCalls('POST', `/rest/servicedeskapi/request/${REQUEST}/comment`)
  expect(comment.body).toEqual({ body: 'Thanks, we are on it.', public: true })
  await page.waitForTimeout(500)
  const writes = (await h.forgeCalls()).filter((c) => c.fn === 'requestJira' && c.method !== 'GET')
  expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([`POST /rest/servicedeskapi/request/${REQUEST}/comment`])
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('- updateFields:')
  expect(await h.jiraCalls('POST', `/rest/api/3/issue/${ISSUE}/comment`)).toHaveLength(0)
})

test('P6 portal switched off at the edge: the customer is told so', async ({ page }) => {
  await installHarness(page, { surface: 'portal', remote: { status: 409, body: { error: 'The portal is not enabled' } } })
  await gotoHarness(page)
  await expect(page.getByText(/The customer portal is not enabled for the agent \(HTTP 409\)/)).toBeVisible({ timeout: 20_000 })
})
