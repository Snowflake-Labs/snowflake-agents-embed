import { test, expect } from '@playwright/test'
import { cloudUrl, e2eAuthMode, hasOauthIdpCredentials, isOauthMode } from '../load-env.js'
import { connectViaPopup } from '../helpers/oauthPopup.js'
import { ask, newChat, openOverview } from '../helpers/extension.js'

const mode = e2eAuthMode()
const tag = mode ? `@auth-${mode}` : '@auth'

test.describe('authorisation', { tag: [tag, '@negative'] }, () => {
  test.skip(!mode, 'E2E_AUTH_MODE is unset')
  test.skip(!process.env.TABLEAU_CLOUD_URL?.trim(), 'TABLEAU_CLOUD_URL is unset')
  test.skip(isOauthMode(mode) && !hasOauthIdpCredentials(mode), 'OAuth IdP test user unset')

  async function signedIn(page: Parameters<typeof openOverview>[0]) {
    const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
    if (isOauthMode(mode)) await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
    await newChat(ext)
    return ext
  }

  test('Z1 FQN outside AGENT_ALLOW_LIST is Agent not allowed', async ({ page }) => {
    const ext = await signedIn(page)
    await page.route('**/api/agent/run', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.continue({ postData: JSON.stringify({ ...body, agentFqn: 'OTHER.DB.AGENT' }) })
    })
    await ask(page, ext, 'What is the profit ratio on this view?')
    await expect(ext.locator('.turn-error')).toContainText(/Agent not allowed|do not have access/i, { timeout: 30_000 })
  })

  test('Z2 a malformed FQN is 400', async ({ page }) => {
    const ext = await signedIn(page)
    await page.route('**/api/agent/run', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.continue({ postData: JSON.stringify({ ...body, agentFqn: 'not-a-valid-fqn' }) })
    })
    await ask(page, ext, 'What is the profit ratio on this view?')
    await expect(ext.locator('.turn-error')).toBeVisible({ timeout: 30_000 })
  })
})
