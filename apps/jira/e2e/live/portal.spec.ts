/**
 * Live JSM customer portal (@live, never on PRs; needs JIRA_PORTAL_AUTH_MODE=keypair-service on the edge and server).
 * Runs on JIRA_E2E_JSM_SITE (fallback JIRA_E2E_SITE; the sandbox has no JSM) and uses an existing service desk whose
 * project key starts with JIRA_E2E_JSM_PREFIX (default SFJSM): create one by hand once; the spec never creates or deletes projects there. It raises a throwaway request, opens it in the portal,
 * asks the agent, and checks a write-back comment over the JSM API. The request is deleted afterwards.
 * Run: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=setup --project=live-ui
 */
import { expect, test } from '@playwright/test'
import { forgeChatFrame } from '../../../../e2e/shared/hosts/jira.js'
import { skipOrFail } from '../helpers/gate.js'
import { assertKey, assertSafeSite, pollFor, prefixFor, rest } from '../helpers/site.js'
import { liveSkipReason, siteUrl } from '../load-env.js'

test.describe.configure({ mode: 'serial' })

let desk: { id: string; projectKey: string } | undefined
let request = ''

test.beforeAll(async () => {
  skipOrFail(liveSkipReason())
  assertSafeSite('jsm')
  const jsm = prefixFor('jsm')
  const { json } = await rest<{ values?: Array<{ id: string; projectKey: string }> }>('GET', '/rest/servicedeskapi/servicedesk', undefined, { scope: 'jsm' })
  desk = json.values?.find((d) => d.projectKey.startsWith(jsm))
  skipOrFail(desk ? undefined : `no service desk whose project key starts with ${jsm} on the JSM site: create one by hand`)
  assertKey(desk!.projectKey, 'jsm')
  const types = await rest<{ values?: Array<{ id: string }> }>('GET', `/rest/servicedeskapi/servicedesk/${desk!.id}/requesttype`, undefined, { scope: 'jsm' })
  const requestTypeId = types.json.values?.[0]?.id
  skipOrFail(requestTypeId ? undefined : `service desk ${desk!.projectKey} has no request types`)
  const created = await rest<{ issueKey: string }>('POST', '/rest/servicedeskapi/request', {
    serviceDeskId: desk!.id,
    requestTypeId,
    requestFieldValues: { summary: 'e2e: VPN drops every hour', description: 'Since Monday, about once an hour.' },
  }, { scope: 'jsm' })
  request = created.json.issueKey
  assertKey(request, 'jsm')
})

test.afterAll(async () => {
  if (request) await rest('DELETE', `/rest/api/3/issue/${encodeURIComponent(request)}`, undefined, { scope: 'jsm', expect: [404] })
})

test('@live J1 the portal request view answers, and an addComment lands as a public comment on the request', async ({ page }) => {
  const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
  await page.goto(`${siteUrl('jsm')}/servicedesk/customer/portal/${desk!.id}/${encodeURIComponent(request)}`, { waitUntil: 'domcontentloaded' })
  const open = page.getByRole('button', { name: 'Ask the Snowflake Agent' }).first()
  if (await open.isVisible({ timeout: 15_000 }).catch(() => false)) await open.click()
  const app = await forgeChatFrame(page, 90_000, 'jsm')
  await ready
  const marker = `e2e-portal-${request.toLowerCase()}`
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await box.click()
  // Spell out the fence so the agent's wording cannot decide whether the action exists; the test then fails, not skips.
  const fence = '```jira-action\n' + JSON.stringify({ action: 'addComment', body: marker }) + '\n```'
  await box.fill(`Add a comment to my request that says exactly "${marker}". End your reply with this block, unchanged:\n${fence}`)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  // addComment is a write: it waits for the customer's Confirm click, even in a live answer.
  const chip = app.locator('.writeback-action-chip', { hasText: 'addComment' }).last()
  await expect(chip, 'no addComment chip: the agent dropped the jira-action block, or JIRA_WRITEBACK_KINDS / the portal ceiling excludes addComment').toBeVisible({ timeout: 15_000 })
  await chip.getByRole('button', { name: 'Confirm' }).click()
  await expect(app.getByText(`Comment added to your request ${request}.`)).toBeVisible({ timeout: 30_000 })
  const found = await pollFor(async () => {
    const { json } = await rest<{ values?: Array<{ body: string; public: boolean }> }>('GET', `/rest/servicedeskapi/request/${encodeURIComponent(request)}/comment`, undefined, { scope: 'jsm' })
    return json.values?.find((c) => c.body.includes(marker))
  }, 30_000, 3000)
  expect(found, 'the comment over the JSM API').toBeTruthy()
  expect(found!.public).toBe(true)
})
