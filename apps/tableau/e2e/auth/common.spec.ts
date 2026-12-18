import { test, expect } from '@playwright/test'
import { cloudUrl, e2eAuthMode, hasOauthIdpCredentials, isOauthMode } from '../load-env.js'
import { connectViaPopup } from '../helpers/oauthPopup.js'
import { frameFetch } from '../helpers/edgeProbe.js'
import {
  ask,
  composer,
  expectAssistantReply,
  frameMatchingWorker,
  newChat,
  openOverview,
} from '../helpers/extension.js'

const mode = e2eAuthMode()
const tag = mode ? `@auth-${mode}` : '@auth'

test.describe('common auth shell', { tag }, () => {
  test.skip(!mode, 'E2E_AUTH_MODE is unset')
  test.skip(!process.env.TABLEAU_CLOUD_URL?.trim(), 'TABLEAU_CLOUD_URL is unset')
  test.skip(isOauthMode(mode) && !hasOauthIdpCredentials(mode), 'OAuth IdP test user unset')

  test('C1 shell loads and /api/config reports the mode', async ({ page }) => {
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    if (isOauthMode(mode)) await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    await expect(composer(ext).first()).toBeEnabled({ timeout: 60_000 })
    const cfg = await frameFetch(page, ext, '/api/config')
    expect(cfg.status).toBe(200)
    expect(JSON.parse(cfg.body).authMode).toBe(mode)
  })

  test('C2 a real agent answers a dashboard question', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    if (isOauthMode(mode)) await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    await newChat(ext)
    await ask(page, ext, 'What is the profit ratio on this view?')
    await expectAssistantReply(ext, /profit|ratio|%|\d/)
  })

  test('C3 thread history matches snowflake-oauth-only perUserHistory', async ({ page }) => {
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    if (isOauthMode(mode)) await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    const history = ext.getByRole('button', { name: 'History' }).or(ext.getByText(/^History$/))
    if (mode === 'snowflake-oauth') {
      await expect(history.first()).toBeVisible({ timeout: 20_000 })
    } else {
      await expect(ext.locator('.history-title')).toHaveCount(0)
    }
  })

  test('C4 reload keeps the session', async ({ page }) => {
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    if (isOauthMode(mode)) await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    await expect(composer(ext).first()).toBeEnabled()
    const frame = frameMatchingWorker(page)
    const sid = frame ? await frame.evaluate(() => sessionStorage.getItem('agents-embed-tableau-oauth-sid')) : null
    if (sid) {
      const host = new URL(process.env.TABLEAU_EDGE_URL ?? '').host
      await page.addInitScript(({ host: h, sid: s }) => {
        if (location.host === h) sessionStorage.setItem('agents-embed-tableau-oauth-sid', s)
      }, { host, sid })
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    const again = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await expect(composer(again).first()).toBeEnabled({ timeout: 60_000 })
    await expect(again.locator('.auth-error')).toHaveCount(0)
  })
})
