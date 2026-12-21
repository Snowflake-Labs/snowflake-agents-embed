/** H1-H8: auth mint per mode, record context preamble, bridge pinning and theme on the real SPA build, all /api mocked. */
import { expect, test } from '@playwright/test'
import { HARNESS_JWT, PARENT_ORIGIN, gotoHarness, harnessAsk, installHarness, openHarness } from './harness.js'
import { INCIDENT_SYS_ID } from './fakeBridgePage.js'

const answered = (h: Awaited<ReturnType<typeof openHarness>>) =>
  expect(h.app.locator('.turn-assistant').last()).toContainText('Hello', { timeout: 15_000 })

test('H1 external-oauth: getJwt over the bridge, /session/jwt with the parent origin, then a run with X-Edge-Session', async ({ page }) => {
  const h = await openHarness(page)
  const types = (await h.bridgeCalls()).map((c) => c.type)
  expect(types).toContain('init')
  expect(types).toContain('getJwt')
  const mint = h.callsTo('POST', '/session/jwt')
  expect(mint).toHaveLength(1)
  expect(mint[0].body).toEqual({ token: HARNESS_JWT, parentOrigin: PARENT_ORIGIN })
  await harnessAsk(h.app, 'hello')
  await answered(h)
  const run = h.callsTo('POST', '/api/agent/run')
  expect(run).toHaveLength(1)
  expect(run[0].headers['x-edge-session']).toBeTruthy()
  expect(run[0].headers['x-user-access-token']).toBeUndefined()
})

test('H2 a refused ServiceNow sign-in shows the user-mapping guidance and no run happens', async ({ page }) => {
  const h = await installHarness(page, { sessionStatus: 401 })
  await gotoHarness(page)
  await expect(h.app.getByText(/Snowflake did not accept your ServiceNow sign-in/)).toBeVisible({ timeout: 20_000 })
  await expect(h.app.getByText(/\(HTTP 401\)/)).toBeVisible()
  expect(h.callsTo('POST', '/api/agent/run')).toHaveLength(0)
})

test('H3 the bridge page refuses getJwt: the error names the JWT provider and no mint is made', async ({ page }) => {
  const h = await installHarness(page, { jwt: null })
  await gotoHarness(page)
  await expect(h.app.getByText(/could not create a sign-in token: No JWT provider configured/)).toBeVisible({ timeout: 20_000 })
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H4 the record context is prepended to the run body', async ({ page }) => {
  const h = await openHarness(page)
  await harnessAsk(h.app, 'summarize this incident')
  await answered(h)
  const raw = JSON.stringify(h.runBodies().at(-1))
  for (const s of [
    '[ServiceNow context]', 'Surface: Service Operations Workspace', 'Table: incident', `Sys ID: ${INCIDENT_SYS_ID}`,
    'Number: INC0010001', 'short_description: Email is down for the sales floor', 'priority: 1 - Critical',
    'caller_id: (empty)', 'User: Ada Agent', 'summarize this incident',
  ]) expect(raw, s).toContain(s)
})

test('H5 a portal page without a record sends only the surface', async ({ page }) => {
  const h = await openHarness(page, { init: { context: null, surface: 'portal', surfaceName: 'Employee Center' } })
  await harnessAsk(h.app, 'hi there')
  await answered(h)
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).toContain('Surface: Employee Center')
  expect(raw).not.toContain('Sys ID:')
})

test('H6 pat mode mints a service session for the parent and never asks for a JWT', async ({ page }) => {
  const h = await openHarness(page, { mode: 'pat' })
  expect(h.callsTo('POST', '/session/service')[0].body).toEqual({ parentOrigin: PARENT_ORIGIN })
  expect((await h.bridgeCalls()).map((c) => c.type)).not.toContain('getJwt')
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H7 an inst that is not the framing origin leaves the bridge disconnected: no postMessage, no mint', async ({ page }) => {
  const h = await installHarness(page, { query: `inst=${encodeURIComponent('http://localhost:9999')}` })
  await gotoHarness(page)
  await expect(h.app.getByText(/ServiceNow did not answer the sign-in request/)).toBeVisible({ timeout: 20_000 })
  expect(await h.bridgeCalls()).toHaveLength(0)
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H8 the instance dark theme reaches the chat', async ({ page }) => {
  const h = await openHarness(page, { init: { theme: 'dark' } })
  await expect(h.app.locator('html')).toHaveAttribute('data-agents-theme', 'dark')
})
