/** S-H1..S-H5: auth mint, context preamble and bridge pinning on the real SPA build, all /api mocked. */
import { expect, test } from '@playwright/test'
import { HARNESS_JWT, harnessAsk, installHarness, gotoHarness, openHarness } from './harness.js'

test('H1 oauth mode: getJwt over the bridge, then session mint, then a run with X-Edge-Session', async ({ page }) => {
  const h = await openHarness(page, { jwt: HARNESS_JWT })
  const types = (await h.bridgeCalls()).map((c) => c.type)
  expect(types).toContain('init')
  expect(types).toContain('getJwt')
  const mint = h.callsTo('POST', '/session/jwt')
  expect(mint).toHaveLength(1)
  expect((mint[0].body as { jwt: string }).jwt).toBe(HARNESS_JWT)

  await harnessAsk(h.app, 'hello')
  await expect(h.app.locator('.turn-assistant').last()).toContainText('Hello', { timeout: 15_000 })
  const run = h.callsTo('POST', '/api/agent/run')
  expect(run).toHaveLength(1)
  expect(run[0].headers['x-edge-session']).toBeTruthy()
})

test('H2 sign-in failure shows the Federation Id guidance and no run is possible', async ({ page }) => {
  const h = await installHarness(page, { jwt: HARNESS_JWT, sessionStatus: 401 })
  await gotoHarness(page)
  await expect(h.app.getByText(/Snowflake did not accept your Salesforce sign-in \(HTTP 401\)/)).toBeVisible({ timeout: 20_000 })
  await expect(h.app.getByText(/Federation Id/)).toBeVisible()
  expect(h.callsTo('POST', '/api/agent/run')).toHaveLength(0)
})

test('H3 parent refuses getJwt: the error surfaces and no session call is made', async ({ page }) => {
  const h = await installHarness(page, { jwt: null })
  await gotoHarness(page)
  await expect(h.app.getByText(/Salesforce could not create a sign-in token/)).toBeVisible({ timeout: 20_000 })
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})

test('H4 record context is prepended to the run body', async ({ page }) => {
  const h = await openHarness(page, { jwt: HARNESS_JWT })
  await harnessAsk(h.app, 'summarize this account')
  await expect(h.app.locator('.turn-assistant').last()).toContainText('Hello', { timeout: 15_000 })
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).toContain('[Salesforce context]')
  expect(raw).toContain('Object: Account')
  expect(raw).toContain('Record Id: 001000000000001AAA')
  expect(raw).toContain('Record name: Acme Corp')
  expect(raw).toContain('Industry: Retail')
  expect(raw).toContain('Description: (empty)')
  expect(raw).toContain('User: Ada Admin')
  expect(raw).toContain('summarize this account')
})

test('H5 a non-record page sends no record preamble', async ({ page }) => {
  const h = await openHarness(page, { jwt: HARNESS_JWT, init: { context: null } })
  await harnessAsk(h.app, 'hi there')
  await expect(h.app.locator('.turn-assistant').last()).toContainText('Hello', { timeout: 15_000 })
  const raw = JSON.stringify(h.runBodies().at(-1))
  expect(raw).not.toContain('Record Id:')
  expect(raw).toContain('hi there')
})

test('H6 an untrusted lex origin leaves the bridge disconnected: no postMessage, no mint', async ({ page }) => {
  const h = await installHarness(page, { jwt: HARNESS_JWT, query: 'lex=https%3A%2F%2Fevil.example.com&edge=http%3A%2F%2Flocalhost%3A4179' })
  await gotoHarness(page)
  await expect(h.app.getByText(/Not running inside Salesforce|Salesforce did not answer the sign-in request/).first()).toBeVisible({ timeout: 20_000 })
  expect(await h.bridgeCalls()).toHaveLength(0)
  expect(h.callsTo('POST', '/session/jwt')).toHaveLength(0)
})
