import { test, expect } from '@playwright/test'
import { OAUTH_SID_KEY, cloudUrl, e2eAuthMode, hasOauthIdpCredentials, isOauthMode, WORKER_ORIGIN } from '../load-env.js'
import { allowedOrigin, edgeApi, frameFetch } from '../helpers/edgeProbe.js'
import { connectViaPopup } from '../helpers/oauthPopup.js'
import { ask, composer, frameMatchingWorker, openOverview } from '../helpers/extension.js'

const mode = e2eAuthMode()

test.describe('oauth broker', { tag: ['@auth-snowflake-oauth', '@auth-external-oauth'] }, () => {
  test.skip(!isOauthMode(mode), `E2E_AUTH_MODE=${mode ?? 'unset'} is not an OAuth mode`)
  test.skip(!process.env.TABLEAU_CLOUD_URL?.trim(), 'TABLEAU_CLOUD_URL is unset')

  test('O1 sign-in panel then popup enables the composer', async ({ page }) => {
    test.skip(!hasOauthIdpCredentials(mode), 'OAuth IdP test user unset')
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await expect(ext.getByText(/Sign in to Snowflake/i)).toBeVisible({ timeout: 30_000 })
    await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    await expect(composer(ext).first()).toBeEnabled()
  })

  test('O2 401 on agent/run refreshes without a new popup', async ({ page }) => {
    test.skip(!hasOauthIdpCredentials(mode), 'OAuth IdP test user unset')
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    let runs = 0
    let refresh = 0
    await page.route('**/oauth/refresh', async (route) => {
      refresh += 1
      await route.fallback()
    })
    await page.route('**/api/agent/run', async (route) => {
      runs += 1
      if (runs === 1) {
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Unauthorized' }),
        })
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
    test.skip(!hasOauthIdpCredentials(mode), 'OAuth IdP test user unset')
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    const frame = frameMatchingWorker(page)
    await frame!.evaluate((key) => sessionStorage.setItem(key, 'forged-or-expired-sid-value-________'), OAUTH_SID_KEY)
    const res = await frameFetch(page, ext, '/api/agents')
    expect(res.status).toBe(401)
    // The edge will not mint a session for a sid the broker does not know (410, so not "no edge").
    const mint = await frameFetch(page, ext, '/session/oauth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sid: 'forged-or-expired-sid-value-________' }),
    })
    expect(mint.status).toBe(410)
    expect(mint.body).not.toMatch(/"session"/)
    await page.reload({ waitUntil: 'domcontentloaded' })
    const again = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await expect(again.getByText(/Sign in to Snowflake/i)).toBeVisible({ timeout: 30_000 })
  })

  test('O4 bind cookie rejects a callback in a fresh browser', async ({ browser }) => {
    const api = await edgeApi()
    const origin = allowedOrigin()
    const init = await api.post('/oauth/init', {
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      data: { handle: 'ab'.repeat(32), tableauUser: 'e2e@example.com' },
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
    const origin = allowedOrigin()
    const init = await api.post('/oauth/init', {
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      data: { handle: 'b'.repeat(64), tableauUser: 'e2e@example.com' },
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
    const origin = allowedOrigin()
    const res = await api.post('/oauth/refresh', {
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      data: { sid: 'c'.repeat(43) },
    })
    expect(res.status()).toBe(404)
    await api.dispose()
  })

  test('O7 nogrant user is agent_forbidden without a refresh loop', {
    tag: '@negative',
  }, async ({ page }) => {
    test.skip(mode !== 'snowflake-oauth', 'O7 is snowflake-oauth only')
    test.skip(!process.env.E2E_NOGRANT_USER || !process.env.E2E_NOGRANT_PASSWORD, 'E2E_NOGRANT_* unset')
    const prevUser = process.env.TABLEAU_OAUTH_TEST_USER
    const prevPass = process.env.TABLEAU_OAUTH_TEST_PASSWORD
    process.env.TABLEAU_OAUTH_TEST_USER = process.env.E2E_NOGRANT_USER
    process.env.TABLEAU_OAUTH_TEST_PASSWORD = process.env.E2E_NOGRANT_PASSWORD
    try {
      const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
      let refresh = 0
      await page.route('**/oauth/refresh', async (route) => {
        refresh += 1
        await route.fallback()
      })
      await connectViaPopup(page, ext, 'snowflake')
      await ask(page, ext, 'What is the profit ratio on this view?')
      await expect(ext.locator('.turn-error')).toContainText(/do not have access|Agent not allowed/i, { timeout: 60_000 })
      expect(refresh).toBe(0)
    } finally {
      process.env.TABLEAU_OAUTH_TEST_USER = prevUser
      process.env.TABLEAU_OAUTH_TEST_PASSWORD = prevPass
    }
  })

  test('O8 blocked user is network_policy_blocked', { tag: '@negative' }, async ({ page }) => {
    test.fixme(true, 'SPCS egress to Snowflake bypasses user network policies, so BLOCKED still reaches Cortex (no 390422); needs a different block mechanism')
    test.skip(mode !== 'snowflake-oauth', 'O8 is snowflake-oauth only')
    test.skip(!process.env.E2E_BLOCKED_USER || !process.env.E2E_BLOCKED_PASSWORD, 'E2E_BLOCKED_* unset')
    const prevUser = process.env.TABLEAU_OAUTH_TEST_USER
    const prevPass = process.env.TABLEAU_OAUTH_TEST_PASSWORD
    process.env.TABLEAU_OAUTH_TEST_USER = process.env.E2E_BLOCKED_USER
    process.env.TABLEAU_OAUTH_TEST_PASSWORD = process.env.E2E_BLOCKED_PASSWORD
    try {
      const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
      await connectViaPopup(page, ext, 'snowflake')
      await ask(page, ext, 'What is the profit ratio on this view?')
      await expect(ext.locator('.turn-error')).toContainText(/network policy/i, { timeout: 60_000 })
    } finally {
      process.env.TABLEAU_OAUTH_TEST_USER = prevUser
      process.env.TABLEAU_OAUTH_TEST_PASSWORD = prevPass
    }
  })
})
