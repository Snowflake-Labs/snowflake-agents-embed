import { test, expect } from '@playwright/test'
import { OAUTH_SID_KEY, WORKER_ORIGIN, e2eAuthMode, isOauthMode, liveSkipReason, loadRepoEnv } from '../load-env.js'
import { frameFetch } from '../helpers/edgeProbe.js'
import { ask, composer, expectAssistantReply, frameMatchingWorker, newChat, openWorkbook } from '../helpers/extension.js'

loadRepoEnv()

const mode = e2eAuthMode()
const tag = mode ? `@auth-${mode}` : '@auth'

// OAuth modes reuse the sid captured by oauth.setup.ts (no test user), so they need that setup to have run.
test.describe('common auth shell', { tag }, () => {
  test.skip(!mode, 'E2E_AUTH_MODE is unset')
  test.beforeEach(() => {
    const why = liveSkipReason()
    test.skip(Boolean(why), why ?? '')
  })

  test('C1 shell loads and /api/config reports the mode', async ({ page }) => {
    const ext = await openWorkbook(page)
    await expect(composer(ext).first()).toBeEnabled({ timeout: 60_000 })
    const cfg = await frameFetch(page, ext, '/api/config')
    expect(cfg.status).toBe(200)
    expect(JSON.parse(cfg.body).authMode).toBe(mode)
  })

  test('C2 a real agent answers a workbook question', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openWorkbook(page)
    await newChat(ext)
    await ask(page, ext, 'Which columns does this workbook have?')
    await expectAssistantReply(ext, /region|category|sales|\d/i)
  })

  test('C3 thread history matches snowflake-oauth-only perUserHistory', async ({ page }) => {
    const ext = await openWorkbook(page)
    const history = ext.getByRole('button', { name: 'History' }).or(ext.getByText(/^History$/))
    if (mode === 'snowflake-oauth') {
      await expect(history.first()).toBeVisible({ timeout: 20_000 })
    } else {
      await expect(ext.locator('.history-title')).toHaveCount(0)
    }
  })

  test('C4 reload keeps the session', async ({ page }) => {
    const ext = await openWorkbook(page)
    await expect(composer(ext).first()).toBeEnabled()
    const frame = frameMatchingWorker(page)
    const sid = frame ? await frame.evaluate((key) => sessionStorage.getItem(key), OAUTH_SID_KEY) : null
    if (sid && isOauthMode(mode)) {
      const host = new URL(WORKER_ORIGIN).host
      await page.addInitScript(({ host: h, key, sid: s }) => {
        if (location.host === h) sessionStorage.setItem(key, s)
      }, { host, key: OAUTH_SID_KEY, sid })
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    const again = await openWorkbook(page)
    await expect(composer(again).first()).toBeEnabled({ timeout: 60_000 })
    await expect(again.locator('.auth-error')).toHaveCount(0)
  })
})
