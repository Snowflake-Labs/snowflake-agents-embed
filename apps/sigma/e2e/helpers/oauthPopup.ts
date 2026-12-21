import { expect, test, type Page } from '@playwright/test'
import { composer, type Ext } from './extension.js'

/** Rewrite a JSON POST body and set Content-Length so the server reads the mutated payload. */
export async function rewriteJsonPost(
  page: Page,
  urlMatch: string,
  mutate: (body: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await page.route(urlMatch, async (route) => {
    const payload = JSON.stringify(mutate(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>))
    const headers = { ...route.request().headers(), 'content-length': String(Buffer.byteLength(payload)) }
    await route.continue({ postData: payload, headers })
  })
}

/** How long a headed run waits for the user to finish the popup: E2E_POPUP_WAIT_MIN minutes, default 5. */
export function popupWaitMs(): number {
  const min = Number(process.env.E2E_POPUP_WAIT_MIN)
  return (Number.isFinite(min) && min > 0 ? min : 5) * 60_000
}

/**
 * Click Try again in the auth-error panel and let the Snowflake popup finish. There is no test
 * user, so the popup completes only when the saved Sigma session also carries live Snowflake SSO
 * cookies (save-session.sh visits the account URL for that). Headed runs wait for the user to
 * finish the popup; headless runs skip with the instructions when it does not self-complete.
 */
export async function connectViaPopup(page: Page, ext: Ext, headed: boolean): Promise<Page> {
  const retry = ext.locator('.auth-error').getByRole('button', { name: /try again/i })
  await expect(retry).toBeVisible({ timeout: 30_000 })
  const popupPromise = page.waitForEvent('popup', { timeout: 30_000 })
  await retry.click()
  const popup = await popupPromise.catch(async (err) => {
    const msg = await ext.locator('.auth-error').innerText({ timeout: 2_000 }).catch(() => '')
    throw new Error(`sign-in popup did not open; panel says "${msg.replace(/\s+/g, ' ').slice(0, 200)}" (${String(err).split('\n')[0]})`)
  })
  await popup.waitForLoadState('domcontentloaded')

  const done = expect(composer(ext).first()).toBeEnabled({ timeout: headed ? popupWaitMs() : 45_000 })
  const ok = await done.then(() => true, () => false)
  if (!ok && !headed) {
    // Say what the popup is waiting on (a login form, a consent page, MFA), so the fix is not guesswork.
    const shown = await popup.locator('h1, h2, [role="heading"], label, button').allInnerTexts().catch(() => [] as string[])
    const what = shown.map((t) => t.trim()).filter(Boolean).slice(0, 6).join(' | ').slice(0, 160)
    await test.info().attach('oauth-popup', { body: await popup.screenshot().catch(() => Buffer.from('')), contentType: 'image/png' })
    test.skip(
      true,
      `the Snowflake sign-in popup did not complete on its own (it shows: ${what || 'nothing readable'}); run the cycle with ` +
        'PLAYWRIGHT_HEADED=1 and finish the popup once, or rerun apps/sigma/e2e/save-session.sh',
    )
  }
  await expect(composer(ext).first()).toBeEnabled({ timeout: 5_000 })
  return popup
}
