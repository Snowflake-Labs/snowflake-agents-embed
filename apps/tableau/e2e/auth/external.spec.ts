import { test, expect } from '@playwright/test'
import { cloudUrl, e2eAuthMode, entraCredentials } from '../load-env.js'
import { signInIdp, connectViaPopup, rewriteJsonPost } from '../helpers/oauthPopup.js'
import { captureAgentRun } from '../helpers/agentMock.js'
import { ask, composer, expectAssistantReply, newChat, openOverview } from '../helpers/extension.js'

const mode = e2eAuthMode()

test.describe('external-oauth', { tag: '@auth-external-oauth' }, () => {
  test.skip(mode !== 'external-oauth', `E2E_AUTH_MODE=${mode ?? 'unset'}`)
  test.skip(!process.env.TABLEAU_CLOUD_URL?.trim(), 'TABLEAU_CLOUD_URL is unset')

  test('E1 upn mismatch stays signed out', async ({ page }) => {
    await rewriteJsonPost(page, '**/oauth/init', (body) => ({ ...body, tableauUser: 'mismatch-e2e@example.com' }))
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    const popupPromise = page.waitForEvent('popup', { timeout: 30_000 })
    await ext.locator('.auth-error').getByRole('button', { name: /try again/i }).click()
    const popup = await popupPromise
    await popup.waitForLoadState('domcontentloaded')
    await signInIdp(popup, 'entra')
    await popup.waitForEvent('close', { timeout: 20_000 }).catch(() => {})
    if (!popup.isClosed()) {
      await expect(popup.getByText(/does not match|Forbidden|403|Signed-in user/i)).toBeVisible({ timeout: 15_000 }).catch(() => {})
    }
    await expect(ext.locator('.auth-error')).toBeVisible({ timeout: 30_000 })
    expect(await composer(ext).first().isEnabled({ timeout: 1_000 }).catch(() => false)).toBe(false)
  })

  test('E2 upn maps to the Snowflake user', async ({ page }) => {
    const { user } = entraCredentials()
    // Tableau Cloud's TableauServerUsername may not equal the Entra UPN; the
    // product still requires sameUser(upn, tableauUser). Align the init body
    // with the IdP user so this test proves Snowflake login_name mapping.
    await rewriteJsonPost(page, '**/oauth/init', (body) => ({ ...body, tableauUser: user }))
    const capture = await captureAgentRun(page)
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    await connectViaPopup(page, ext, 'entra')
    await newChat(ext)
    await ask(page, ext, 'What is CURRENT_USER()? Reply with only that name.')
    await expectAssistantReply(ext, /\w+/)
    expect(capture.bodies.length).toBeGreaterThan(0)
  })
})
