import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test as setup } from '@playwright/test'
import { SLACK_AUTH_FILE } from './load-env.js'

// Reuses a saved app.slack.com session. Otherwise opens the workspace sign-in (SLACK_E2E_WORKSPACE_URL,
// e.g. https://<workspace>.slack.com) headed and waits SLACK_E2E_LOGIN_TIMEOUT_S (default 600) for a person to finish it:
// Slack sign-in sends a code by email, so it cannot be scripted. Never logs values.
setup('slack login', async ({ page }) => {
  if (existsSync(SLACK_AUTH_FILE)) return
  const url = process.env.SLACK_E2E_WORKSPACE_URL
  if (!url) throw new Error('Set SLACK_E2E_WORKSPACE_URL and run with PLAYWRIGHT_HEADED=1 (or save a session at e2e/.auth/user.json)')
  await page.goto(url)
  const waitS = Number(process.env.SLACK_E2E_LOGIN_TIMEOUT_S) || 600
  setup.setTimeout((waitS + 60) * 1000)
  await expect(page).toHaveURL(/app\.slack\.com\/client\//, { timeout: waitS * 1000 })
  mkdirSync(dirname(SLACK_AUTH_FILE), { recursive: true })
  await page.context().storageState({ path: SLACK_AUTH_FILE })
})
