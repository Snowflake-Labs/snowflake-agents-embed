import { existsSync } from 'node:fs'
import type { Frame, Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { installFakeForge } from '../../../apps/jira/e2e/harness/fakeForge.js'
import { ACCOUNT, ISSUE, PROJECT, defaultJira } from '../../../apps/jira/e2e/harness/harness.js'
import { JIRA_AUTH_FILE, siteUrl } from '../../../apps/jira/e2e/load-env.js'
import { assertKey, assertSafeSite, type KeyScope } from '../../../apps/jira/e2e/helpers/site.js'
import type { Ext, HostAdapter } from './types.js'

export const JIRA_LOCAL_ORIGIN = process.env.E2E_JIRA_SPA_URL ?? 'http://localhost:5179'
/** Forge serves Custom UI from the app's CDN origin; Jira frames it (sometimes inside another iframe). */
const FORGE_FRAME = /^https:\/\/[^/]+\.cdn\.prod\.atlassian-dev\.net\//
const APP_TITLE = 'Snowflake Agent'

const composerOf = (ext: Ext) =>
  ext.getByTestId('lexical-composer-input').or(ext.getByPlaceholder('Ask anything...')).or(ext.getByLabel('Message')).first()

/** The Forge Custom UI frame that renders the chat, at whatever depth Jira nests it. */
export async function forgeChatFrame(page: Page, timeoutMs = 90_000, scope: KeyScope = 'software'): Promise<Frame> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    for (const f of page.frames()) {
      if (!FORGE_FRAME.test(f.url())) continue
      if (await composerOf(f).isVisible().catch(() => false)) return f
    }
    if (Date.now() > deadline) throw new Error(`no Forge frame with the chat composer within ${timeoutMs} ms (is the app installed on ${assertSafeSite(scope).host}?)`)
    await page.waitForTimeout(1000)
  }
}

/** Open the issue panel: the "View app actions" icon under the summary, then the app's menu item. */
export async function openIssuePanel(page: Page): Promise<void> {
  const actions = page.getByRole('button', { name: 'View app actions' })
  await actions.first().waitFor({ state: 'visible', timeout: 60_000 })
  await actions.first().click()
  const item = page.getByRole('menuitem', { name: new RegExp(APP_TITLE) })
  if (await item.first().isVisible({ timeout: 10_000 }).catch(() => false)) {
    await item.first().click()
    return
  }
  // No item: the panel is already on the issue (Jira remembers it); forgeChatFrame finds it.
  await page.keyboard.press('Escape')
}

/**
 * Bring each of `target`'s matches into view inside its own frame. chat-core mounts artifacts only when they reach the
 * viewport, and in a Forge panel the chat keeps the newest text in view, so an answer's chart can sit above the frame's
 * visible area. Playwright's scrollIntoView judges visibility by page coordinates, so this scrolls in the frame itself.
 */
export async function revealInPage(page: Page, target: Locator): Promise<void> {
  const all = target.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " turn-assistant ")]').first()
  const items = (await all.count()) ? all.locator('.artifact') : target
  for (let i = 0; i < (await items.count()); i++) {
    await items.nth(i).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(800)
  }
}

/** The deployed Forge app's issue panel on a throwaway issue, with the saved Atlassian session. */
export function jiraForgeHost(mode: string, issueKey: string | (() => string)): HostAdapter {
  return {
    name: 'jira',
    mode,
    notApplicable: [],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    reveal: revealInPage,
    async open(page: Page): Promise<Ext> {
      if (!existsSync(JIRA_AUTH_FILE)) throw new Error(`no Jira session at ${JIRA_AUTH_FILE}; run apps/jira/e2e/save-session.sh first`)
      const key = typeof issueKey === 'function' ? issueKey() : issueKey
      assertKey(key)
      assertSafeSite()
      // The composer renders before the Forge session mint finishes; a send before /api/agents answers is lost.
      const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 120_000 })
      await page.goto(`${siteUrl()}/browse/${encodeURIComponent(key)}`, { waitUntil: 'domcontentloaded' })
      await openIssuePanel(page)
      const frame = await forgeChatFrame(page)
      await ready
      return frame
    },
  }
}

/** The SPA on Vite :5179 at top level with the fake Forge on an issue panel, talking to a local-pat jira-server. */
export function jiraLocalPatHost(): HostAdapter {
  return {
    name: 'jira',
    mode: 'local-pat',
    notApplicable: ['F9'],
    agentFqn: process.env.DEFAULT_AGENT_FQN || undefined,
    async open(page: Page): Promise<Ext> {
      await page.addInitScript(installFakeForge, {
        context: { accountId: ACCOUNT, locale: 'en-US', extension: { type: 'jira:issuePanel', issue: { key: ISSUE }, project: { key: PROJECT } } },
        // local-pat has no edge: a placeholder session; the loopback server ignores it.
        remote: { status: 200, body: { session: 'local-pat', expiresIn: 3600 } },
        jira: defaultJira(null),
      })
      await page.goto(`${JIRA_LOCAL_ORIGIN}/`, { waitUntil: 'domcontentloaded' })
      await expect(composerOf(page.mainFrame())).toBeVisible({ timeout: 60_000 })
      return page.mainFrame()
    },
  }
}
