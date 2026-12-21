// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Link the Slack e2e test user to Snowflake once, in a headed browser that already holds the test user's Slack session.
 *
 *   node apps/slack/e2e/link-test-user.mjs [--timeout <minutes>]
 *
 * The link page checks that Sign in with Slack returns the same user and workspace the Sign in button was made for, so
 * opening it in your everyday browser fails with "signed in to Slack as a different user or workspace" when that browser
 * holds another Slack account. This uses apps/slack/e2e/.auth/user.json (from auth.setup.ts) instead: it opens the DM
 * (SLACK_TEAM_ID, SLACK_E2E_DM_ID in apps/slack/.env.test), sends a message, clicks Sign in, and leaves the Snowflake (or
 * Entra) sign-in to you. It waits for "Linked" in any tab (default 15 minutes). It prints no cookie, token or link URL.
 */
import { chromium } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const AUTH = resolve(APP_DIR, 'e2e/.auth/user.json')

function envFile(path) {
  const out = {}
  if (!existsSync(path)) return out
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    const i = line.indexOf('=')
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  return out
}

const args = process.argv.slice(2)
const minutes = Number(args[args.indexOf('--timeout') + 1]) || 15
const env = { ...envFile(resolve(APP_DIR, '.env.test')), ...process.env }
const team = env.SLACK_TEAM_ID
const dm = env.SLACK_E2E_DM_ID
if (!team || !dm) throw new Error('SLACK_TEAM_ID and SLACK_E2E_DM_ID must be set in apps/slack/.env.test')
if (!existsSync(AUTH)) throw new Error(`no saved Slack session at ${AUTH}: run --project=setup first`)

const browser = await chromium.launch({ headless: false })
const ctx = await browser.newContext({ storageState: AUTH, viewport: { width: 1300, height: 900 } })
const page = await ctx.newPage()
await page.goto(`https://app.slack.com/client/${team}/${dm}`, { waitUntil: 'domcontentloaded' })
await page.getByRole('link', { name: /use slack in your browser/i }).click({ timeout: 5_000 }).catch(() => {})
const chatTab = page.getByRole('tablist', { name: / views$/i }).getByRole('tab', { name: /^(messages|chat)$/i })
const box = page.locator('[data-qa="message_input"] [contenteditable="true"]').or(page.getByRole('textbox', { name: /^message/i })).first()
await box.or(chatTab).first().waitFor({ timeout: 60_000 })
if (!(await box.isVisible()) && (await chatTab.isVisible())) await chatTab.click()
await box.click({ timeout: 30_000 })
await box.fill('hello')
await page.keyboard.press('Enter')

// The private prompt's button is a link to the edge's /link/start page; it opens in a new tab.
const signIn = page.getByRole('link', { name: /^sign in/i }).or(page.getByRole('button', { name: /^sign in/i })).last()
await signIn.waitFor({ timeout: 120_000 })
const [tab] = await Promise.all([ctx.waitForEvent('page', { timeout: 30_000 }), signIn.click()])
console.log('Sign in with Slack runs as the saved test user. Finish the Snowflake (or Entra) sign-in in the new tab.')
// The Snowflake or Entra sign-in can hop tabs, so look for the end page in every open tab.
const linkedIn = async () => {
  for (const p of ctx.pages()) if (await p.getByText(/account is now linked/i).first().isVisible().catch(() => false)) return true
  return false
}
const deadline = Date.now() + minutes * 60_000
let done = false
while (!done && Date.now() < deadline && browser.isConnected()) {
  done = await linkedIn()
  if (!done) await new Promise((r) => setTimeout(r, 2_000))
}
const failed = done ? '' : await tab.locator('body').innerText().catch(() => '')
await browser.close()
if (!done) {
  console.error(`not linked within ${minutes} min${failed ? `; the page said: ${failed.slice(0, 200)}` : ''}`)
  process.exit(1)
}
console.log('linked: the test user can now run the bot and features projects')
