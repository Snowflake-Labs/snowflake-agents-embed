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

/**
 * Tag the message rows on screen before sending, so `reply` only accepts a row rendered after them. Slack virtualizes a
 * long history: the row count stays flat as messages arrive, so a count taken before sending is no anchor.
 */
export async function markSeen(page: Page): Promise<string> {
  const mark = `seen-${Date.now()}`
  await page.evaluate(([m]) => {
    for (const el of document.querySelectorAll('[data-qa="message_container"], [role="listitem"]')) (el as HTMLElement).dataset.e2eSeen = m
  }, [mark])
  return mark
}

/**
 * Close a Slack modal (a leftover App Home or slash-command view, a "what's new" dialog) that covers the composer.
 * Without this, the composer click waits on the overlay until the test times out.
 */
export async function dismissOverlays(page: Page): Promise<void> {
  const overlay = page.locator('.ReactModal__Overlay')
  for (let i = 0; i < 3 && (await overlay.first().isVisible().catch(() => false)); i++) {
    await page.keyboard.press('Escape')
    await overlay.first().waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
  }
}

/** A blocked composer fails in 30 s rather than at the test timeout. */
const CLICK_TIMEOUT = 30_000

/** Send a plain message. */
export async function send(page: Page, text: string): Promise<void> {
  const box = composer(page)
  await dismissOverlays(page)
  await box.click({ timeout: CLICK_TIMEOUT })
  await box.fill(text)
  await page.keyboard.press('Enter')
}

/** Run a slash command. The autocomplete menu can swallow the first Enter, so send a second one if the text is still there. */
export async function slash(page: Page, command: string): Promise<void> {
  const box = composer(page)
  await dismissOverlays(page)
  await box.click({ timeout: CLICK_TIMEOUT })
  // Slack keeps an unsent draft across sessions; typed text would append to it.
  await box.fill('')
  await box.pressSequentially(command, { delay: 15 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  if (((await box.textContent()) ?? '').trim().startsWith('/')) await page.keyboard.press('Enter')
}

/** Wait for a message matching `pattern` below the last row tagged by `markSeen` (`seen`). */
export async function reply(page: Page, pattern: RegExp, seen: string, timeout = 120_000): Promise<Locator> {
  const rows = messages(page)
  let hit = -1
  await expect.poll(async () => {
    const n = await rows.count()
    let last = -1
    for (let i = n - 1; i >= 0 && last < 0; i--) if ((await rows.nth(i).getAttribute('data-e2e-seen').catch(() => null)) === seen) last = i
    for (let i = n - 1; i > last; i--) {
      if ((await rows.nth(i).getAttribute('data-e2e-seen').catch(() => null)) === seen) continue
      if (pattern.test((await rows.nth(i).innerText().catch(() => '')) ?? '')) { hit = i; return true }
    }
    return false
  }, { timeout, intervals: [1_000, 2_000, 3_000] }).toBe(true)
  return rows.nth(hit)
}
