import { test, expect } from '@playwright/test'
import { OAUTH_SID_KEY, WORKER_ORIGIN, e2eAuthMode, isOauthMode, liveSkipReason, loadRepoEnv } from '../load-env.js'
import { allowedOrigin, edgeApi, frameFetch } from '../helpers/edgeProbe.js'
import { connectViaPopup } from '../helpers/oauthPopup.js'
import { ask, composer, frameMatchingWorker, openWorkbook } from '../helpers/extension.js'

loadRepoEnv()

const mode = e2eAuthMode()
const headed = process.env.PLAYWRIGHT_HEADED === '1'
const FORGED = 'forged-or-expired-sid-value-________'

// There is no OAuth test user: the popup completes on the saved SSO cookies or the spec skips (see connectViaPopup).
test.describe('oauth broker', { tag: ['@auth-snowflake-oauth', '@auth-external-oauth'] }, () => {
  test.skip(!isOauthMode(mode), `E2E_AUTH_MODE=${mode ?? 'unset'} is not an OAuth mode`)

  test.describe('in the workbook', () => {
    test.beforeEach(() => {
      const why = liveSkipReason()
      test.skip(Boolean(why), why ?? '')
    })

    test('O1 sign-in panel then popup enables the composer', async ({ page }) => {
      const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
      await expect(ext.getByText(/Sign in to Snowflake/i)).toBeVisible({ timeout: 30_000 })
      await connectViaPopup(page, ext, headed)
      await expect(composer(ext).first()).toBeEnabled()
    })

    test('O2 401 on agent/run refreshes without a new popup', async ({ page }) => {
      const ext = await openWorkbook(page)
      let runs = 0
      let refresh = 0
      await page.route('**/oauth/refresh', async (route) => {
        refresh += 1
        await route.fallback()
      })
      await page.route('**/api/agent/run', async (route) => {
        runs += 1
        if (runs === 1) {
          return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Unauthorized' }) })
        }
        return route.fallback()
      })
      const popups: string[] = []
      page.on('popup', (p) => { popups.push(p.url()) })
      await ask(page, ext, 'ping')
      await expect.poll(() => refresh, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
      expect(popups).toEqual([])
    })

    test('O3 forged sid returns the sign-in prompt', async ({ page }) => {
      const ext = await openWorkbook(page)
      const frame = frameMatchingWorker(page)
      await frame!.evaluate(([key, sid]) => sessionStorage.setItem(key!, sid!), [OAUTH_SID_KEY, FORGED])
      const res = await frameFetch(page, ext, '/api/agents')
      expect(res.status).toBe(401)
      // The edge will not mint a session for a sid the broker does not know (410, so not "no edge").
      const mint = await frameFetch(page, ext, '/session/oauth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sid: FORGED }),
      })
      expect(mint.status).toBe(410)
      expect(mint.body).not.toMatch(/"session"/)
    })
  })

  test.describe('edge only', () => {
    test.beforeEach(() => {
      test.skip(!process.env.SIGMA_EDGE_URL?.trim(), 'SIGMA_EDGE_URL is unset')
    })

    test('O4 bind cookie rejects a callback in a fresh browser', async ({ browser }) => {
      const api = await edgeApi()
      const init = await api.post('/oauth/init', {
        headers: { Origin: allowedOrigin(), 'Content-Type': 'application/json' },
        data: { handle: 'ab'.repeat(32) },
      })
      expect(init.ok()).toBeTruthy()
      const ticket = (await init.json() as { ticket: string }).ticket
      const start = await api.get(`/oauth/start?ticket=${ticket}`, { maxRedirects: 0 })
      expect([302, 303]).toContain(start.status())
      const fresh = await browser.newContext()
      const res = await fresh.request.get(`${WORKER_ORIGIN}/oauth/callback?code=not-a-code&state=${ticket}`)
      expect(res.status()).toBe(403)
      expect(await res.text()).toMatch(/Flow was not started in this browser/)
      await fresh.close()
      await api.dispose()
    })

    test('O5 ticket reuse and unknown tickets', async () => {
      const api = await edgeApi()
      const init = await api.post('/oauth/init', {
        headers: { Origin: allowedOrigin(), 'Content-Type': 'application/json' },
        data: { handle: 'b'.repeat(64) },
      })
      const ticket = (await init.json() as { ticket: string }).ticket
      const first = await api.get(`/oauth/start?ticket=${ticket}`, { maxRedirects: 0 })
      expect([302, 303]).toContain(first.status())
      const reuse = await api.get(`/oauth/start?ticket=${ticket}`, { maxRedirects: 0 })
      expect(reuse.status()).toBe(409)
      const bad = await api.get('/oauth/start?ticket=not-a-ticket', { maxRedirects: 0 })
      expect(bad.status()).toBe(400)
      const unknown = await api.get('/oauth/start?ticket=unknownticket12345', { maxRedirects: 0 })
      expect(unknown.status()).toBe(404)
      await api.dispose()
    })

    test('O6 refresh with an unknown sid is 404', async () => {
      const api = await edgeApi()
      const res = await api.post('/oauth/refresh', {
        headers: { Origin: allowedOrigin(), 'Content-Type': 'application/json' },
        data: { sid: 'c'.repeat(43) },
      })
      expect(res.status()).toBe(404)
      await api.dispose()
    })
  })
})
