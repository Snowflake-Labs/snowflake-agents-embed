import { expect, type Locator, type Page } from '@playwright/test'
import { cloudUrl } from '../load-env.js'
import { actionMarkdown, mockAgentRun, overrideContextSettings, serveLocalDist, type AgentRunCapture } from './agentMock.js'
import { dash, type Dash } from './dashboard.js'
import { ask, assertSessionAlive, newChat, openOverview, type Ext } from './extension.js'

export interface Session {
  page: Page
  ext: Ext
  d: Dash
  capture: AgentRunCapture
}

export interface OpenOptions {
  /** Canned agent reply per call; defaults to a plain "Noted." */
  reply?: string | ((n: number) => string)
  /** Per-page override of the author's context settings (never saved to the workbook). */
  settings?: Record<string, unknown>
}

/** Open the Overview with a mocked agent. Each call starts a fresh VizQL session (clean state). */
export async function openMocked(page: Page, opts: OpenOptions = {}): Promise<Session> {
  await serveLocalDist(page)
  if (opts.settings) await overrideContextSettings(page, opts.settings)
  const capture = await mockAgentRun(page, opts.reply ?? 'Noted.')
  const ext = await openOverview(page, cloudUrl())
  await newChat(ext)
  return { page, ext, d: dash(page), capture }
}

/** The action UI (chip, status or parse error) in the latest assistant turn. */
export function lastActionUi(ext: Ext): Locator {
  return ext.locator('.turn-assistant').last()
    .locator('.tableau-action-chip, .tableau-action-status, .tableau-action-error')
}

/** Ask once and wait for the action UI. */
export async function askForAction(s: Session, prompt = 'please do it'): Promise<Locator> {
  await ask(s.page, s.ext, prompt)
  const ui = lastActionUi(s.ext)
  await expect(ui.first()).toBeVisible({ timeout: 60_000 })
  return ui.first()
}

/** Open the Overview with a mocked agent that emits `action`, ask, and return the action UI. */
export async function runAction(page: Page, action: Record<string, unknown>, opts: Omit<OpenOptions, 'reply'> = {}) {
  const s = await openMocked(page, { ...opts, reply: actionMarkdown(action) })
  const before = await s.d.filters()
  const ui = await askForAction(s)
  return { ...s, ui, before }
}

/** Wait until an auto-applied action has finished (status text no longer "Applying…"). */
export async function settled(ui: Locator): Promise<string> {
  try {
    await expect(ui).not.toHaveClass(/tableau-action-chip/, { timeout: 120_000 })
    await expect(ui).not.toHaveText(/Preparing|Applying|Clearing/i, { timeout: 120_000 })
  } catch (err) {
    await assertSessionAlive(ui.page())
    throw err
  }
  return (await ui.textContent()) ?? ''
}

/** Every worksheet still renders at least one summary row. */
export async function expectDashboardPopulated(d: Dash): Promise<void> {
  for (const sheet of await d.sheetNames()) {
    await expect.poll(() => d.summaryRowCount(sheet), { message: `${sheet} should not be empty` }).toBeGreaterThan(0)
  }
}

/** Filters minus volatile fields, for before/after "unchanged" comparisons. */
export function filterSnapshot(filters: Awaited<ReturnType<Dash['filters']>>): string[] {
  // Tableau reports the same action filter more than once depending on load timing, so compare the distinct set.
  return [...new Set(filters
    .map((f) => `${f.sheet}|${f.fieldName}|${f.filterType}|${f.isAllSelected}|${(f.values ?? []).join(',')}|${f.min ?? ''}|${f.max ?? ''}`))]
    .sort()
}
