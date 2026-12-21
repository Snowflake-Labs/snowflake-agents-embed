/** H1-H9: auth mint per mode, object context preamble, bridge pinning, live context pushes and theme on the real SPA build, all /api mocked. */
import { expect, test } from '@playwright/test'
import { HARNESS_JWT, PARENT_ORIGIN, gotoHarness, harnessAsk, installHarness, openHarness } from './harness.js'
import { DEFAULT_INIT, SALES_ORDER } from './fakeFlpPage.js'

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

test('H2 a refused SAP sign-in shows the guidance and no run happens', async ({ page }) => {
  const h = await installHarness(page, { sessionStatus: 401 })
  await gotoHarness(page)
  await expect(h.app.getByText(/The agent service did not accept your SAP sign-in/)).toBeVisible({ timeout: 20_000 })
  await expect(h.app.getByText(/\(HTTP 401\)/)).toBeVisible()
  expect(h.callsTo('POST', '/api/agent/run')).toHaveLength(0)
})

test('H3 SAP cannot sign: the error names the ICF service and no mint is made', async ({ page }) => {
  const h = await installHarness(page, { jwt: null })
  await gotoHarness(page)
  await expect(h.app.getByText(/SAP could not create a sign-in token: No signing key is configured/)).toBeVisible({ timeout: 20_000 })
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H4 the object context is prepended to the run body', async ({ page }) => {
  const h = await openHarness(page)
  await harnessAsk(h.app, 'summarize this order')
  await answered(h)
  const raw = JSON.stringify(h.runBodies().at(-1))
  for (const s of [
    '[SAP context]', 'Surface: Fiori launchpad', 'System: S4H/100', 'App: SalesOrder-manage', `Object: SalesOrder ${SALES_ORDER}`,
    'SoldToParty: 1000', 'PurchaseOrderByCustomer: PO-77', 'OverallSDProcessStatus: (empty)', 'User: Ada Agent', 'summarize this order',
  ]) expect(raw, s).toContain(s)
})

test('H5 a launchpad home without an object sends only the surface', async ({ page }) => {
  const h = await openHarness(page, { init: { context: null, app: undefined } })
  await harnessAsk(h.app, 'hi there')
  await answered(h)
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).toContain('Surface: Fiori launchpad')
  expect(raw).not.toContain('Object:')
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
  await expect(h.app.getByText(/SAP did not answer the sign-in request/)).toBeVisible({ timeout: 20_000 })
  expect(await h.bridgeCalls()).toHaveLength(0)
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H8 the SAP dark theme reaches the chat', async ({ page }) => {
  const h = await openHarness(page, { init: { theme: 'dark' } })
  await expect(h.app.locator('html')).toHaveAttribute('data-agents-theme', 'dark')
})

test('H9 a contextChanged push from the shell replaces the object sent with the next run', async ({ page }) => {
  const h = await openHarness(page)
  await h.push({
    ...DEFAULT_INIT,
    app: 'Customer-display',
    context: { semanticObject: 'Customer', key: '0000001000', fields: { CustomerName: 'ACME GmbH' } },
  })
  await harnessAsk(h.app, 'who is this')
  await answered(h)
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).toContain('Object: Customer 0000001000')
  expect(raw).toContain('CustomerName: ACME GmbH')
  expect(raw).not.toContain('SoldToParty: 1000')
})

test('H10 a message from a foreign origin is ignored', async ({ page }) => {
  const h = await openHarness(page)
  await page.evaluate(() => {
    // Sent by the parent to itself: neither the SPA's origin nor its window, so the page counts it as rejected.
    window.postMessage({ src: 'snowflake-agents', v: 1, id: 'x', type: 'init' }, '*')
  })
  await expect.poll(() => h.rejected()).toBeGreaterThan(0)
  expect((await h.bridgeCalls()).filter((c) => c.type === 'init')).toHaveLength(1)
})
