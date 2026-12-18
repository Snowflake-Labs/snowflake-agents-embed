import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup, expect } from '@playwright/test'
import { OAUTH_SID_FILE, OAUTH_SID_KEY, isOauthMode, liveSkipReason, workbookUrl } from './load-env.js'
import { connectViaPopup, popupWaitMs } from './helpers/oauthPopup.js'
import { frameMatchingWorker, openWorkbook } from './helpers/extension.js'

// OAuth modes: sign the plugin in once through the broker popup and keep the sid for the live specs.
// With no test user the popup completes only on the saved SSO cookies; otherwise this skips.
setup('capture the Snowflake sid for live specs', async ({ page }) => {
  if (!isOauthMode()) return
  // Headed runs wait for the user to finish the popup (E2E_POPUP_WAIT_MIN, default 5 minutes); keep the test timeout above that.
  if (process.env.PLAYWRIGHT_HEADED === '1') setup.setTimeout(popupWaitMs() + 3 * 60_000)
  const missing = liveSkipReason()
  setup.skip(Boolean(missing), missing ?? '')
  const ext = await openWorkbook(page, workbookUrl(), { injectOauthSid: false })
  await connectViaPopup(page, ext, process.env.PLAYWRIGHT_HEADED === '1')
  const frame = frameMatchingWorker(page)
  const sid = frame ? await frame.evaluate((key) => sessionStorage.getItem(key), OAUTH_SID_KEY) : null
  expect(sid, 'oauth sid in sessionStorage after popup').toBeTruthy()
  mkdirSync(dirname(OAUTH_SID_FILE), { recursive: true })
  writeFileSync(OAUTH_SID_FILE, `${sid}\n`, { mode: 0o600 })
})
