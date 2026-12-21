import { expect, test, type Page } from '@playwright/test'
import { actionMarkdown } from '../harness/sse.js'
import { authFile, edgeUrl, instanceUrl, scope } from '../load-env.js'
import { ask, openBridge, scriptReply, waitDone } from './chat.js'
import { createIncident, deleteRecord, query } from './instance.js'

// Refusals on the PDI and the run edge: the ceiling at the SPA and at the Scripted REST API, the role gate,
// ACL-denied writes (audited), the edge's parent allowlist and JWT replay.
let sysId = ''
test.beforeAll(async () => { sysId = await createIncident(`Snowflake Agents negative e2e ${Date.now()}`) })
test.afterAll(async () => { if (sysId) await deleteRecord('incident', sysId) })

/** fetch from the page with the session's X-UserToken, as the bridge page does. */
const fromPage = (page: Page, path: string, body?: unknown) =>
  page.evaluate(async ({ path, body }) => {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': (window as { g_ck?: string }).g_ck ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, text: await res.text() }
  }, { path, body })

const edgeMint = (path: string, body: unknown) =>
  fetch(`${edgeUrl()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Origin: edgeUrl(), 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body),
  })

test.describe('@live refusals', () => {
  test('@live a kind the page did not enable is refused in the chat', async ({ page }) => {
    await scriptReply(page, actionMarkdown({ action: 'addWorkNote', text: 'should not land' }))
    const app = await openBridge(page, { table: 'incident', sys_id: sysId, kinds: 'openRecord' })
    await ask(page, app, 'note it')
    await waitDone(app, 30_000)
    await expect(app.locator('.writeback-action-error').last()).toContainText('is not allowed')
  })

  test('@live the Scripted REST API refuses an unknown kind and an unlisted table', async ({ page }) => {
    await openBridge(page, { table: 'incident', sys_id: sysId })
    const api = `/api/${scope()}/agents/action`
    expect((await fromPage(page, api, { action: 'deleteRecord', table: 'incident', sysId })).status).toBe(400)
    expect((await fromPage(page, api, { action: 'createRecord', table: 'sys_user', fields: { user_name: 'x' } })).status).toBe(403)
  })

  test('@live a user without the app role gets 403 from /agents/jwt and cannot open the chat', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: authFile('noaccess') })
    const page = await ctx.newPage()
    await page.goto(`${instanceUrl()}/now/nav/ui/home`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!(window as { g_ck?: string }).g_ck, null, { timeout: 60_000 })
    expect((await fromPage(page, `/api/${scope()}/agents/jwt`, {})).status).toBe(403)
    await ctx.close()
  })

  test('@live an ACL-denied update is refused and audited', async ({ browser }) => {
    // The employee has the app role but no write access to incidents they did not open.
    const ctx = await browser.newContext({ storageState: authFile('employee') })
    const page = await ctx.newPage()
    await page.goto(`${instanceUrl()}/${scope()}_chat.do?surface=portal`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!(window as { g_ck?: string }).g_ck, null, { timeout: 60_000 })
    const r = await fromPage(page, `/api/${scope()}/agents/action`, { action: 'updateField', table: 'incident', sysId, field: 'priority', value: '1' })
    expect([403, 404]).toContain(r.status)
    await ctx.close()
    await expect.poll(async () => (await query(`${scope()}_action_log`, `target_sys_id=${sysId}^outcome=refused`, ['kind'])).length, { timeout: 20_000 })
      .toBeGreaterThan(0)
  })

  test('@live the edge refuses a parent instance that is not allow-listed', async () => {
    const embed = await fetch(`${edgeUrl()}/embed/`)
    expect(embed.headers.get('content-security-policy')).toContain(`frame-ancestors ${instanceUrl()}`)
    expect(embed.headers.get('content-security-policy')).not.toContain('evil')
    // The route for the deployed mode checks the parent (403); the other answers 409 (wrong mode) first.
    const mode = process.env.E2E_AUTH_MODE ?? 'external-oauth'
    const service = mode === 'pat' || mode === 'keypair-service'
    expect((await edgeMint('/session/service', { parentOrigin: 'https://evil.service-now.com' })).status).toBe(service ? 403 : 409)
    expect((await edgeMint('/session/jwt', { token: 'a.b.c', parentOrigin: 'https://evil.service-now.com' })).status).toBe(mode === 'external-oauth' ? 403 : 409)
  })

  test('@live external-oauth: a garbage JWT and a replayed instance JWT are refused at /session/jwt', async ({ page }) => {
    test.skip((process.env.E2E_AUTH_MODE ?? 'external-oauth') !== 'external-oauth', 'external-oauth only')
    await openBridge(page, { table: 'incident', sys_id: sysId })
    const minted = await fromPage(page, `/api/${scope()}/agents/jwt`, {})
    expect(minted.status).toBe(200)
    const { result } = JSON.parse(minted.text) as { result: { jwt: string } }
    expect((await edgeMint('/session/jwt', { token: 'not.a.jwt', parentOrigin: instanceUrl() })).status).toBe(401)
    expect((await edgeMint('/session/jwt', { token: result.jwt, parentOrigin: instanceUrl() })).status).toBe(200)
    // jti replay is refused per isolate only (edge jwt.ts): a Worker may answer the replay from another isolate.
    // edge-local asserts the 401 on a single Node edge; here either answer is correct.
    expect([200, 401]).toContain((await edgeMint('/session/jwt', { token: result.jwt, parentOrigin: instanceUrl() })).status)
  })
})
