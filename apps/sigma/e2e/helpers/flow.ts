import { expect, type Locator, type Page } from '@playwright/test'
import { workbookUrl } from '../load-env.js'
import { actionMarkdown, mockAgentRun, overrideContextSettings, serveLocalDist, type AgentRunCapture } from './agentMock.js'
import { liveControls, type ControlReading } from './controls.js'
import { ask, assertSessionAlive, lastActionUi, newChat, openWorkbook, type Ext } from './extension.js'

export { lastActionUi }

export interface Session {
  page: Page
  ext: Ext
  capture: AgentRunCapture
  /** Read the workbook controls back through the plugin's own context preamble. */
  controls(): Promise<ControlReading[]>
}

export interface OpenOptions {
  /** Canned agent reply per call; defaults to a plain "Noted." */
  reply?: string | ((n: number) => string)
  /** Per-page override of the author's editor-panel settings (never saved to the workbook). */
  settings?: Record<string, unknown>
}

/** Open the persistent workbook with a mocked agent and a fresh chat. */
export async function openMocked(page: Page, opts: OpenOptions = {}): Promise<Session> {
  await serveLocalDist(page)
  if (opts.settings) await overrideContextSettings(page, opts.settings)
  const capture = await mockAgentRun(page, opts.reply ?? 'Noted.')
  const ext = await openWorkbook(page, workbookUrl())
  await newChat(ext)
  return { page, ext, capture, controls: () => liveControls(page, ext, capture) }
}

/** Ask once and wait for the action UI. */
export async function askForAction(s: Session, prompt = 'please do it'): Promise<Locator> {
  await ask(s.page, s.ext, prompt)
  const ui = lastActionUi(s.ext)
  await expect(ui.first()).toBeVisible({ timeout: 60_000 })
  return ui.first()
}

/** A mocked reply that carries `markdown` only on the given 1-based agent calls and "Noted." otherwise (control read-backs). */
export function replyOnCalls(markdown: string, ...calls: number[]): (n: number) => string {
  return (n) => (calls.includes(n) ? markdown : 'Noted.')
}

/** Open the workbook with a mocked agent that emits `action` on its 2nd call (the 1st is the control read-back), ask, and return the action UI. */
export async function runAction(page: Page, action: Record<string, unknown>, opts: Omit<OpenOptions, 'reply'> = {}) {
  const s = await openMocked(page, { ...opts, reply: replyOnCalls(actionMarkdown(action), 2) })
  const before = await s.controls()
  const ui = await askForAction(s)
  return { ...s, ui, before }
}

/** Wait until an auto-applied action has finished (status text no longer "Applying…"). */
export async function settled(ui: Locator): Promise<string> {
  try {
    await expect(ui).not.toHaveClass(/writeback-action-chip/, { timeout: 60_000 })
    await expect(ui).not.toHaveText(/Preparing|Applying|Clearing/i, { timeout: 60_000 })
  } catch (err) {
    await assertSessionAlive(ui.page())
    throw err
  }
  return (await ui.textContent()) ?? ''
}

/** Controls as comparable strings, for before/after "unchanged" checks. */
export function controlSnapshot(controls: ControlReading[]): string[] {
  return controls.map((c) => `${c.name}|${c.type}|${c.value}`).sort()
}
