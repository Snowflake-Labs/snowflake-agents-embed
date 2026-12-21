import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup, expect } from '@playwright/test'
import { OAUTH_SID_FILE, OAUTH_SID_KEY, WORKER_ORIGIN, isOauthMode, liveSkipReason, readOauthSid, workbookUrl } from './load-env.js'
import { connectViaPopup, popupWaitMs } from './helpers/oauthPopup.js'
import { frameMatchingWorker, openWorkbook } from './helpers/extension.js'

// OAuth modes: sign the plugin in once through the broker popup and keep the sid for the live specs.
// With no test user the popup completes only on the saved SSO cookies; otherwise this skips.
// Each project of a cycle runs this again; a sid captured for the same edge in the last 3 hours is reused, so a headed
// cycle asks for the popup once (a full cycle outlasts 20 minutes; the broker keeps a session 12 hours and every run has
// its own edge). Any other sid is removed: a stale one would fail every spec instead of skipping them.
const SID_EDGE_FILE = `${OAUTH_SID_FILE}.edge`
const SID_REUSE_MS = 3 * 60 * 60_000

function reusableSid(): boolean {
  try {
    const sameEdge = readFileSync(SID_EDGE_FILE, 'utf8').trim() === WORKER_ORIGIN
    return sameEdge && Date.now() - statSync(OAUTH_SID_FILE).mtimeMs < SID_REUSE_MS && Boolean(readOauthSid())
  } catch {
    return false
  }
}

setup('capture the Snowflake sid for live specs', async ({ page }) => {
  if (!isOauthMode()) return
  if (reusableSid()) return
  rmSync(OAUTH_SID_FILE, { force: true })
  rmSync(SID_EDGE_FILE, { force: true })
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
  writeFileSync(SID_EDGE_FILE, `${WORKER_ORIGIN}\n`, { mode: 0o600 })
})
