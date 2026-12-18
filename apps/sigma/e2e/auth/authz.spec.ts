import { test, expect } from '@playwright/test'
import { e2eAuthMode, liveSkipReason, workbookUrl } from '../load-env.js'
import { ask, newChat, openWorkbook } from '../helpers/extension.js'

const mode = e2eAuthMode()
const tag = mode ? `@auth-${mode}` : '@auth'

// Live: uses the saved Sigma session and, in the OAuth modes, the sid saved by oauth-setup (no IdP test user).
test.describe('authorisation', { tag: [tag, '@negative'] }, () => {
  test.skip(!mode, 'E2E_AUTH_MODE is unset')
  test.beforeEach(() => {
    const why = liveSkipReason()
    test.skip(Boolean(why), why ?? '')
  })

  async function signedIn(page: Parameters<typeof openWorkbook>[0]) {
    const ext = await openWorkbook(page, workbookUrl())
    await newChat(ext)
    return ext
  }

  test('Z1 FQN outside AGENT_ALLOW_LIST is Agent not allowed', async ({ page }) => {
    const ext = await signedIn(page)
    await page.route('**/api/agent/run', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.continue({ postData: JSON.stringify({ ...body, agentFqn: 'OTHER.DB.AGENT' }) })
    })
    await ask(page, ext, 'What is the total of Sales in this element?')
    await expect(ext.locator('.turn-error')).toContainText(/Agent not allowed|do not have access/i, { timeout: 30_000 })
  })

  test('Z2 a malformed FQN is 400', async ({ page }) => {
    const ext = await signedIn(page)
    await page.route('**/api/agent/run', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.continue({ postData: JSON.stringify({ ...body, agentFqn: 'not-a-valid-fqn' }) })
    })
    await ask(page, ext, 'What is the total of Sales in this element?')
    await expect(ext.locator('.turn-error')).toBeVisible({ timeout: 30_000 })
  })
})
