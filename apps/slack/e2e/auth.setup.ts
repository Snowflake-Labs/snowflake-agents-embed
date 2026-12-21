import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test as setup, type Page } from '@playwright/test'
import { SLACK_AUTH_FILE } from './load-env.js'

/** The signed-in user's id, from the web client's local config (null when it is not there yet). */
async function sessionUserId(page: Page, team: string): Promise<string | null> {
  await page.goto(`https://app.slack.com/client/${team}`, { waitUntil: 'domcontentloaded' })
  const read = () => page.evaluate((t) => {
    try {
      return (JSON.parse(localStorage.getItem('localConfig_v2') || '{}').teams?.[t]?.user_id as string | undefined) ?? null
    } catch {
      return null
    }
  }, team)
  await expect.poll(read, { timeout: 30_000 }).not.toBeNull().catch(() => {})
  return read()
}

// Reuses a saved app.slack.com session. Otherwise opens the workspace sign-in (SLACK_E2E_WORKSPACE_URL,
// e.g. https://<workspace>.slack.com) headed and waits SLACK_E2E_LOGIN_TIMEOUT_S (default 600) for a person to finish it:
// Slack sign-in sends a code by email, so it cannot be scripted. Never logs values.
setup('slack login', async ({ page, browser }) => {
  if (!existsSync(SLACK_AUTH_FILE)) {
    const url = process.env.SLACK_E2E_WORKSPACE_URL
    if (!url) throw new Error('Set SLACK_E2E_WORKSPACE_URL and run with PLAYWRIGHT_HEADED=1 (or save a session at e2e/.auth/user.json)')
    await page.goto(url)
    const waitS = Number(process.env.SLACK_E2E_LOGIN_TIMEOUT_S) || 600
    setup.setTimeout((waitS + 60) * 1000)
    await expect(page).toHaveURL(/app\.slack\.com\/client\//, { timeout: waitS * 1000 })
    mkdirSync(dirname(SLACK_AUTH_FILE), { recursive: true })
    await page.context().storageState({ path: SLACK_AUTH_FILE })
  }
  // The bot project acts as the saved session's user; the features project mints a session for SLACK_E2E_USER_ID.
  // They must be the same user, or one of them runs unlinked (write-back fails on "Sign in to Snowflake").
  const team = process.env.SLACK_TEAM_ID
  const want = process.env.SLACK_E2E_USER_ID
  if (!team || !want) return
  const ctx = await browser.newContext({ storageState: SLACK_AUTH_FILE })
  try {
    const got = await sessionUserId(await ctx.newPage(), team)
    if (got && got !== want) {
      throw new Error(
        `the saved Slack session (e2e/.auth/user.json) is user ${got}, but SLACK_E2E_USER_ID in apps/slack/.env.test is ${want}. ` +
          'Set SLACK_E2E_USER_ID to the session user, or delete user.json and sign in as that user, then link it once ' +
          '(node apps/slack/e2e/link-test-user.mjs).',
      )
    }
  } finally {
    await ctx.close()
  }
})
