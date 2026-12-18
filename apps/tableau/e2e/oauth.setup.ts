import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup, expect } from '@playwright/test'
import { OAUTH_SID_FILE, cloudUrl, e2eAuthMode, hasOauthIdpCredentials, isOauthMode } from './load-env.js'
import { connectViaPopup } from './helpers/oauthPopup.js'
import { frameMatchingWorker, openOverview } from './helpers/extension.js'

setup('capture Snowflake/Entra sid for mocked/cloud/live', async ({ page }) => {
  if (!isOauthMode()) return
  const mode = e2eAuthMode()
  if (!hasOauthIdpCredentials(mode)) return
  const ext = await openOverview(page, cloudUrl(), { injectOauthSid: false })
  await connectViaPopup(page, ext, mode === 'external-oauth' ? 'entra' : 'snowflake')
  const frame = frameMatchingWorker(page)
  const sid = frame ? await frame.evaluate(() => sessionStorage.getItem('agents-embed-tableau-oauth-sid')) : null
  expect(sid, 'oauth sid in sessionStorage after popup').toBeTruthy()
  mkdirSync(dirname(OAUTH_SID_FILE), { recursive: true })
  writeFileSync(OAUTH_SID_FILE, `${sid}\n`, { mode: 0o600 })
})
