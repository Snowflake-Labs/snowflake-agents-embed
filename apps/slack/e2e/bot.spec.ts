/**
 * The bot in app.slack.com (dev workspace): real Slack-signed traffic through the deployed edge and
 * SPCS server. Needs the session from auth.setup.ts and a DM with the app (SLACK_E2E_DM_ID). Live: touches Slack and Snowflake, so ask before running.
 */
import { expect, test } from '@playwright/test'
import { messages, openConversation, reply, send, slash } from './helpers/slack-web.js'
import { SLACK_AUTH_FILE } from './load-env.js'
import { existsSync } from 'node:fs'

const team = process.env.SLACK_TEAM_ID ?? ''
const dm = process.env.SLACK_E2E_DM_ID ?? ''
// Slack rejects slash commands in threads, and an assistant-view app's DM tab is one.
const slashAt = process.env.SLACK_E2E_SLASH_ID || dm
const question = process.env.SLACK_E2E_QUESTION ?? 'What are the top 3 product categories by sales?'

test.describe.configure({ mode: 'serial' })
test.beforeEach(() => {
  test.skip(!existsSync(SLACK_AUTH_FILE), 'no Slack session; run the setup project first')
  test.skip(!team, 'SLACK_TEAM_ID is not set')
})

// Signed-in users get an answer; a user who has not linked gets the sign-in ephemeral instead.
test('DM: a question gets an agent answer or the sign-in prompt', async ({ page }) => {
  test.skip(!dm, 'SLACK_E2E_DM_ID is not set')
  await openConversation(page, team, dm)
  const before = await messages(page).count()
  await send(page, question)
  const r = await reply(page, /sign in to snowflake|\w{20,}/i, before + 1, 180_000)
  await expect(r).toBeVisible()
})

test('/snowflake agents lists agents or asks to sign in', async ({ page }) => {
  test.skip(!dm, 'SLACK_E2E_DM_ID is not set')
  await openConversation(page, team, slashAt)
  const before = await messages(page).count()
  await slash(page, '/snowflake agents')
  await reply(page, /which agent should answer|no agents are available|sign in to snowflake/i, before, 60_000)
})

test('the Sign in button points at the edge link start', async ({ page }) => {
  test.skip(!dm, 'SLACK_E2E_DM_ID is not set')
  test.skip(process.env.E2E_SLACK_LINKED === '1', 'the test user is already linked')
  await openConversation(page, team, slashAt)
  const before = await messages(page).count()
  await slash(page, '/snowflake agents')
  const r =await reply(page, /sign in to snowflake/i, before, 60_000)
  const href = await r.getByRole('link', { name: /sign in to snowflake/i }).or(r.getByRole('button', { name: /sign in to snowflake/i })).first().getAttribute('href')
  if (href) expect(new URL(href).origin).toBe(new URL(process.env.EDGE_PUBLIC_URL ?? href).origin)
})

// Write-back in the DM (any user can turn it on from Home; a channel needs a workspace admin): ask for a post,
// expect one result line (applied or a reasoned refusal), then turn it back off.
test('write-back: an allowed action reports its result once', async ({ page }) => {
  test.skip(!dm, 'SLACK_E2E_DM_ID is not set')
  test.skip(process.env.SLACK_ALLOW_WRITEBACK !== '1', 'write-back is off for this deployment')
  test.setTimeout(360_000)
  const toggle = async (on: boolean) => {
    await openConversation(page, team, dm)
    await page.locator('[data-qa="app_home"]').click()
    const state = page.getByText(/write-back in dms is (on|off)/i).first()
    await expect(state).toBeVisible({ timeout: 60_000 })
    if (/ is on/i.test(await state.innerText()) !== on) await page.getByRole('button', { name: on ? /^turn on$/i : /^turn off$/i }).click()
    await expect(page.getByText(on ? /write-back in dms is on/i : /write-back in dms is off/i).first()).toBeVisible({ timeout: 30_000 })
  }
  try {
    await toggle(true)
    await openConversation(page, team, dm)
    await page.locator('[data-qa="ai_app_new_chat"]').or(page.getByRole('button', { name: /new chat/i })).first().click().catch(() => {})
    await send(page, 'Post a one-line summary of the top product category by sales here')
    const r = page.locator('[data-qa="message_container"]').filter({ hasText: /posted the message|not applied \(postMessage\)|already applied/i }).last()
    await expect(r).toBeVisible({ timeout: 240_000 })
  } finally {
    await toggle(false).catch(() => {})
  }
})

// The assistant pane opens from the app's top-bar entry; Slack shows it only to paid workspaces with Agents & AI Apps on.
// A linked user gets the agent's sample questions; an unlinked one gets the Sign in button.
test('assistant pane: a new thread shows suggested prompts or the sign-in prompt', async ({ page }) => {
  test.skip(process.env.SLACK_E2E_ASSISTANT !== '1', 'set SLACK_E2E_ASSISTANT=1 when the app has the assistant view')
  test.skip(!dm, 'SLACK_E2E_DM_ID is not set')
  await openConversation(page, team, dm)
  await page.locator('[data-qa="ai_app_new_chat"]').or(page.getByRole('button', { name: /new chat/i })).first().click()
  await expect(page.locator('[data-qa="suggested_prompts"] button').first()
    .or(page.getByRole('button', { name: /sign in to snowflake/i })).first()).toBeVisible({ timeout: 60_000 })
})
