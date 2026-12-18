/**
 * app.slack.com helpers for the bot-surface specs. Selectors prefer `data-qa` (stable across Slack
 * web releases) and fall back to ARIA roles. Never logs message text that may carry user data.
 */
import { expect, type Locator, type Page } from '@playwright/test'

export const SLACK_WEB = 'https://app.slack.com/client'

/** Open a conversation (`C…` channel or `D…` DM) in the workspace. */
export async function openConversation(page: Page, team: string, conversation: string): Promise<void> {
  await page.goto(`${SLACK_WEB}/${team}/${conversation}`, { waitUntil: 'domcontentloaded' })
  // A first visit offers the desktop app; stay in the browser.
  await page.getByRole('link', { name: /use slack in your browser/i }).click({ timeout: 5_000 }).catch(() => {})
  // An app DM reopens on its last tab; if that was Home, switch back to Chat (assistant view) or Messages.
  const chatTab = page.getByRole('tablist', { name: / views$/i }).getByRole('tab', { name: /^(messages|chat)$/i })
  await expect(composer(page).or(chatTab).first()).toBeVisible({ timeout: 60_000 })
  if (!(await composer(page).isVisible()) && (await chatTab.isVisible())) await chatTab.click()
  await expect(composer(page)).toBeVisible({ timeout: 60_000 })
}

export const composer = (page: Page): Locator =>
  page.locator('[data-qa="message_input"] [contenteditable="true"]').or(page.getByRole('textbox', { name: /^message/i })).first()

/** The newest message rows, newest last. */
export const messages = (page: Page): Locator => page.locator('[data-qa="message_container"]').or(page.getByRole('listitem').filter({ has: page.locator('[data-qa="message-text"]') }))

/** Send a plain message. */
export async function send(page: Page, text: string): Promise<void> {
  const box = composer(page)
  await box.click()
  await box.fill(text)
  await page.keyboard.press('Enter')
}

/** Run a slash command. The autocomplete menu can swallow the first Enter, so send a second one if the text is still there. */
export async function slash(page: Page, command: string): Promise<void> {
  const box = composer(page)
  await box.click()
  await box.pressSequentially(command, { delay: 15 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  if (((await box.textContent()) ?? '').trim().startsWith('/')) await page.keyboard.press('Enter')
}

/** Wait for a message newer than `after` rows that matches `pattern`. */
export async function reply(page: Page, pattern: RegExp, after: number, timeout = 120_000): Promise<Locator> {
  const rows = messages(page)
  await expect.poll(async () => {
    const n = await rows.count()
    for (let i = n - 1; i >= after; i--) if (pattern.test((await rows.nth(i).innerText().catch(() => '')) ?? '')) return true
    return false
  }, { timeout, intervals: [1_000, 2_000, 3_000] }).toBe(true)
  return rows.filter({ hasText: pattern }).last()
}
