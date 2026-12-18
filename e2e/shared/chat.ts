import { expect, type Download, type Page, type Locator } from '@playwright/test'
import type { Ext } from './hosts/types.js'

export class ChatPage {
  constructor(readonly page: Page, readonly ext: Ext, private readonly reveal?: (page: Page, target: Locator) => Promise<void>) {}

  composer(): Locator {
    return this.ext.getByTestId('lexical-composer-input').or(this.ext.locator('textarea')).first()
  }

  lastTurn(): Locator {
    return this.ext.locator('.turn-assistant').last()
  }

  async newChat(): Promise<void> {
    const btn = this.ext.getByRole('button', { name: 'New chat' }).first()
    if (!(await btn.isVisible().catch(() => false))) {
      await this.ext.getByRole('button', { name: 'History' }).click({ timeout: 3_000 }).catch(() => {})
    }
    if (await btn.isVisible({ timeout: 2_000 }).catch(() => false)) await btn.click()
    await expect(this.composer()).toBeVisible()
  }

  async ask(question: string): Promise<void> {
    const c = this.composer()
    await c.click()
    await c.fill(question)
    const send = this.ext.getByRole('button', { name: 'Send', exact: true })
    await expect(send).toBeEnabled({ timeout: 10_000 })
    await send.click()
    await expect(this.ext.locator('.turn-user').last()).toContainText(question.slice(0, 20), { timeout: 20_000 })
  }

  async waitDone(timeout = 150_000): Promise<Locator> {
    const turn = this.lastTurn()
    await expect(turn).toHaveClass(/turn-status-done/, { timeout })
    return turn
  }

  async askAndWait(question: string): Promise<Locator> {
    await this.ask(question)
    const turn = await this.waitDone()
    // Artifacts mount when they reach the viewport; some hosts (Jira) grow the frame below the page fold.
    if (this.reveal) await this.reveal(this.page, turn.locator('.artifact').first()).catch(() => {})
    return turn
  }

  async openMenu(): Promise<void> {
    const trigger = this.ext.locator('.composer-menu-trigger').first()
    await trigger.click()
  }

  async pickSkill(name: string): Promise<void> {
    await this.openMenu()
    await this.ext.locator('.skills-submenu').getByRole('button', { name: 'Skills' }).click().catch(() => {})
    await this.ext.locator('.skills-submenu-item').filter({ hasText: name }).first().click()
  }

  /** Skills are multi-select, so the menu stays open; in a narrow host element it covers the composer. */
  async closeMenu(): Promise<void> {
    const trigger = this.ext.locator('.composer-menu-trigger').first()
    if ((await trigger.getAttribute('aria-expanded')) === 'true') await trigger.click()
  }

  async toggleThinking(): Promise<Locator> {
    const t = this.ext.locator('.thinking-toggle').first()
    await t.click()
    return t
  }

  steps(turn: Locator): Locator {
    return turn.locator('li.step')
  }

  async expandSteps(turn: Locator): Promise<void> {
    const toggle = turn.locator('button.steps-toggle')
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  }

  async download(trigger: () => Promise<void>): Promise<Download> {
    const [d] = await Promise.all([this.page.waitForEvent('download', { timeout: 20_000 }), trigger()])
    return d
  }
}
