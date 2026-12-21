/**
 * S1-S14: each visual auth mode (stamped into visual.js like the packager does) and its error copy for 401/403/network,
 * as written in packages/powerbi/src/auth/usePowerBiAuth.ts. The shell prefixes a sign-in error with "Could not connect: ".
 */
import { expect, test, type FrameLocator } from '@playwright/test'
import { AAD_TOKEN } from './fakeVisualHost.js'
import { SHARED_SECRET, ask, composer, loadHarness, openHarness, waitDone } from './harness.js'

const authError = (app: FrameLocator) => app.locator('.auth-error')

test.describe('entra-sso', () => {
  test('S1 signs in with the host AAD token and gates every call on the minted edge session', async ({ page }) => {
    const h = await openHarness(page)
    expect((await h.hostCalls()).map((c) => c.method).slice(0, 2)).toEqual(['acquireAADTokenstatus', 'acquireAADToken'])
    expect(h.callsTo('POST', '/token/exchange').map((c) => c.body)).toEqual([{ entraToken: AAD_TOKEN }])
    // The token's name claim is the signed-in user.
    await expect(h.app.getByText('Ada', { exact: false }).first()).toBeVisible()
    await ask(h.app, 'hi')
    await waitDone(h.app)
    for (const c of h.calls.filter((x) => x.path.startsWith('/api/'))) {
      expect(c.headers['x-edge-session'], c.path).toBe('harness-edge-session-1')
      expect(c.headers['x-agents-session'], c.path).toBeUndefined()
    }
  })

  const STATUS_COPY: Array<[number, string]> = [
    [1, 'This visual was not granted the Azure AD authentication privilege.'],
    [2, 'Single sign-on is not supported where this report is shown (private org-store visuals, embedded reports and Teams cannot use it). Ask your admin for the shared-secret build.'],
    [3, 'Your Power BI admin has not enabled Azure AD authentication for custom visuals.'],
  ]
  for (const [status, copy] of STATUS_COPY) {
    test(`S2 AAD privilege status ${status} shows its copy and never calls the edge`, async ({ page }) => {
      const h = await loadHarness(page, { host: { aadStatus: status } })
      await expect(authError(h.app)).toContainText(`Could not connect: ${copy}`)
      expect(await h.hostCalls('acquireAADToken')).toHaveLength(0)
      expect(h.calls).toHaveLength(0)
    })
  }

  for (const status of [401, 403]) {
    test(`S3 a ${status} from /token/exchange says the account may not be mapped`, async ({ page }) => {
      const h = await loadHarness(page, { exchange: () => ({ status, body: { error: 'Unauthorized' } }) })
      await expect(authError(h.app)).toContainText('Could not connect: Sign-in was rejected. Your account may not be mapped to a Snowflake user.')
      expect(h.calls.filter((c) => c.path.startsWith('/api/'))).toHaveLength(0)
    })
  }

  test('S4 another /token/exchange failure shows its status, and Try again recovers', async ({ page }) => {
    const h = await loadHarness(page, { exchange: (n) => (n === 1 ? { status: 502, body: { error: 'Bad gateway' } } : undefined) })
    await expect(authError(h.app)).toContainText('Could not connect: Sign-in failed (502).')
    await h.app.getByRole('button', { name: 'Try again' }).click()
    await expect(composer(h.app)).toBeVisible()
    expect(h.callsTo('POST', '/token/exchange')).toHaveLength(2)
  })

  test('S5 a network failure on /token/exchange shows the browser error', async ({ page }) => {
    const h = await loadHarness(page, { exchange: () => 'network' })
    await expect(authError(h.app)).toContainText('Could not connect: Failed to fetch')
    await expect(h.app.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('S6 a 401 mid-session re-exchanges the AAD token once and retries the run', async ({ page }) => {
    const h = await openHarness(page, { reply: (n) => (n === 1 ? { status: 401, body: { error: 'Unauthorized' } } : 'Answered after a fresh sign-in.') })
    await ask(h.app, 'hi')
    await waitDone(h.app)
    await expect(h.app.locator('.turn-assistant').last()).toContainText('Answered after a fresh sign-in.')
    expect(h.callsTo('POST', '/token/exchange')).toHaveLength(2)
    expect(h.callsTo('POST', '/api/agent/run').map((c) => c.headers['x-edge-session'])).toEqual(['harness-edge-session-1', 'harness-edge-session-2'])
  })
})

test.describe('gateway', () => {
  test('S7 the device-code prompt opens the verification page through launchUrl, then the poll signs in', async ({ page }) => {
    const h = await loadHarness(page, { authMode: 'gateway', gateway: { poll: [{ status: 202, body: { status: 'pending' } }, { status: 200 }] } })
    await expect(authError(h.app)).toContainText('Sign in: enter code HARN-ESS1 at https://microsoft.com/devicelogin. Waiting for you to finish…')
    expect((await h.hostCalls('launchUrl')).map((c) => c.args)).toEqual([['https://microsoft.com/devicelogin']])
    await expect(composer(h.app)).toBeVisible({ timeout: 15_000 })
    expect(h.callsTo('POST', '/session/poll').map((c) => c.body)).toEqual([{ deviceCode: 'harness-device-code' }, { deviceCode: 'harness-device-code' }])
    expect(await h.hostCalls('acquireAADToken')).toHaveLength(0)
    await ask(h.app, 'hi')
    await waitDone(h.app)
    expect(h.callsTo('POST', '/api/agent/run')[0].headers['x-edge-session']).toBe('harness-edge-session-1')
  })

  test('S8 /session/start 404 says gateway sign-in is off; other statuses show the status', async ({ page }) => {
    const off = await loadHarness(page, { authMode: 'gateway', gateway: { start: { status: 404, body: { error: 'Not found' } } } })
    await expect(authError(off.app)).toContainText('Could not connect: Gateway sign-in is not enabled on this edge.')
    const failed = await loadHarness(await page.context().newPage(), { authMode: 'gateway', gateway: { start: { status: 502, body: { error: 'Sign-in could not start' } } } })
    await expect(authError(failed.app)).toContainText('Could not connect: Sign-in could not start (502).')
    expect(await failed.hostCalls('launchUrl')).toHaveLength(0)
  })

  test('S9 a 403 from /session/poll says the sign-in was declined', async ({ page }) => {
    const h = await loadHarness(page, { authMode: 'gateway', gateway: { poll: [{ status: 403, body: { status: 'denied', error: 'authorization_declined' } }] } })
    await expect(authError(h.app)).toContainText('Could not connect: Sign-in was declined, expired or your account has no access.', { timeout: 15_000 })
  })

  test('S10 a 401 from /session/poll shows its status', async ({ page }) => {
    const h = await loadHarness(page, { authMode: 'gateway', gateway: { poll: [{ status: 401, body: { error: 'Unauthorized' } }] } })
    await expect(authError(h.app)).toContainText('Could not connect: Sign-in failed (401).', { timeout: 15_000 })
  })

  test('S11 a network failure on /session/start shows the browser error', async ({ page }) => {
    const h = await loadHarness(page, { authMode: 'gateway', gateway: { start: 'network' } })
    await expect(authError(h.app)).toContainText('Could not connect: Failed to fetch')
  })
})

test.describe('shared-secret', () => {
  test('S12 no sign-in: every call carries the stamped secret and no edge session', async ({ page }) => {
    const h = await openHarness(page, { authMode: 'shared-secret' })
    await ask(h.app, 'hi')
    await waitDone(h.app)
    expect(h.callsTo('POST', '/token/exchange')).toHaveLength(0)
    expect(await h.hostCalls('acquireAADTokenstatus')).toHaveLength(0)
    const api = h.calls.filter((c) => c.path.startsWith('/api/'))
    expect(api.length).toBeGreaterThan(3)
    for (const c of api) {
      expect(c.headers['x-agents-session'], c.path).toBe(SHARED_SECRET)
      expect(c.headers['x-edge-session'], c.path).toBeUndefined()
    }
  })

  for (const [status, error] of [[401, 'Unauthorized'], [403, 'Forbidden']] as const) {
    test(`S13 a ${status} from the edge surfaces its error and nothing reminted`, async ({ page }) => {
      const h = await openHarness(page, { authMode: 'shared-secret', api: { status, body: { error } } })
      await expect(h.app.locator('.fetch-error-banner')).toContainText(error)
      expect(h.callsTo('POST', '/token/exchange')).toHaveLength(0)
      // No Try again: there is no sign-in to retry in this mode.
      await expect(h.app.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    })
  }

  test('S14 a network failure on /api surfaces the browser error', async ({ page }) => {
    const h = await openHarness(page, { authMode: 'shared-secret', api: 'network' })
    await expect(h.app.locator('.fetch-error-banner')).toContainText('Failed to fetch')
  })
})
