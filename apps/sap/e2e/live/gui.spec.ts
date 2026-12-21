/**
 * Live SAP GUI service specs against the CAL system: the launch-code exchange of the anonymous /sap/bc/zsfagents_gui node.
 * The HTML viewer itself (SAP GUI for Windows, WebView2) is not driven here; see docs/sap/sap-versions.md.
 */
import { expect, test, type APIRequestContext } from '@playwright/test'

const base = process.env.SAP_BASE_URL?.replace(/\/$/, '')
const client = process.env.SAP_CLIENT ?? '100'
const creds = (who: 'AGT' | 'NOR') => ({ user: process.env[`SFA_E2E_${who}_USER`], password: process.env[`SFA_E2E_${who}_PASSWORD`] })
test.skip(!(base && creds('AGT').user && creds('AGT').password), 'SAP_BASE_URL and the SFA_E2E_* users are not set')

const SAME_ORIGIN = { 'X-SfAgents': '1', 'Sec-Fetch-Site': 'same-origin' }
const page = (code: string) => `/sap/bc/zsfagents_gui/page?sap-client=${client}&code=${code}&so=SalesOrder`

async function codeFor(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, who: 'AGT' | 'NOR') {
  const ctx = await playwright.request.newContext({
    baseURL: base,
    ignoreHTTPSErrors: true,
    httpCredentials: { username: creds(who).user ?? '', password: creds(who).password ?? '' },
  })
  const cfg = await ctx.get(`/sap/bc/zsfagents/config?sap-client=${client}`, { headers: SAME_ORIGIN })
  if (cfg.status() !== 200) return { status: cfg.status(), code: '' }
  const { csrf } = (await cfg.json()) as { csrf: string }
  const res = await ctx.post(`/sap/bc/zsfagents/gui-code?sap-client=${client}`, { headers: { ...SAME_ORIGIN, 'X-CSRF-Token': csrf } })
  return { status: res.status(), code: res.status() === 200 ? ((await res.json()) as { code: string }).code : '' }
}

const anonymous = (playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }) =>
  playwright.request.newContext({ baseURL: base, ignoreHTTPSErrors: true })

test('a launch code redeems once, then the GUI session token opens only the GUI routes', async ({ playwright }) => {
  const { status, code } = await codeFor(playwright, 'AGT')
  expect(status).toBe(200)
  expect(code).toMatch(/^[0-9a-f]{64}$/)

  const web = await anonymous(playwright)
  const first = await web.get(page(code))
  expect(first.status()).toBe(200)
  expect(first.headers()['content-security-policy']).toMatch(/script-src 'nonce-[0-9a-f]{32}'.*frame-src https:\/\/.+frame-ancestors 'none'/)
  const html = await first.text()
  const token = /"token":"([0-9a-f]{64})"/.exec(html)?.[1]
  expect(token).toBeTruthy()
  expect(html).not.toContain(code)

  expect((await web.get(page(code))).status()).toBe(410) // single use

  const gui = { 'X-SfAgents': '1', 'X-SfAgents-Gui': token! }
  // Signing happens in the user's own GUI session, never in this anonymous service.
  expect((await web.get(`/sap/bc/zsfagents_gui/jwt?sap-client=${client}`, { headers: gui })).status()).toBe(404)

  const cfg = await web.get(`/sap/bc/zsfagents_gui/config?sap-client=${client}`, { headers: gui })
  expect(cfg.status()).toBe(200)
  expect(await cfg.json()).toMatchObject({ settings: { allowWriteback: true } })

  // The mailbox is empty until the user's own GUI session answers an event.
  expect((await web.get(`/sap/bc/zsfagents_gui/result?sap-client=${client}&id=${'0'.repeat(32)}`, { headers: gui })).status()).toBe(404)
})

test('unknown, malformed and tokenless calls are refused', async ({ playwright }) => {
  const web = await anonymous(playwright)
  expect((await web.get(page('f'.repeat(64)))).status()).toBe(403)
  expect((await web.get(page('nope'))).status()).toBe(403)
  const route = (r: string) => `/sap/bc/zsfagents_gui/${r}?sap-client=${client}`
  expect((await web.get(route('config'), { headers: { 'X-SfAgents': '1', 'X-SfAgents-Gui': 'a'.repeat(64) } })).status()).toBe(401)
  expect((await web.get(route('config'), { headers: { 'X-SfAgents-Gui': 'a'.repeat(64) } })).status()).toBe(403)
  expect((await web.get(route('config'))).status()).toBe(403)
  expect((await web.post(route('page'))).status()).toBe(405)
})

test('a code expires after 60 seconds', async ({ playwright }) => {
  test.setTimeout(150_000)
  const { code } = await codeFor(playwright, 'AGT')
  await new Promise((ok) => setTimeout(ok, 63_000))
  expect((await (await anonymous(playwright)).get(page(code))).status()).toBe(410)
})

test('a user without the ZSFAGENTS role cannot get a code', async ({ playwright }) => {
  test.skip(!creds('NOR').user, 'SFA_E2E_NOR is not set')
  expect((await codeFor(playwright, 'NOR')).status).toBe(403)
})
