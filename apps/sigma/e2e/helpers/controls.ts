import { expect, type Page } from '@playwright/test'
import type { FakeCall, FakeVariable } from '../harness/fakeSigma.js'
import type { AgentRunCapture } from './agentMock.js'
import { ask, newChat, type Ext } from './extension.js'

export interface ControlReading {
  name: string
  type: string
  value: string
}

/**
 * Parse the `Controls: Name (type) = value; ...` segment of the plugin's context preamble.
 * Live runs read control state back through this, so a write-back is proven by Sigma's own
 * variable update reaching the plugin, with no scraping of Sigma's DOM.
 */
export function parseControls(prompt: string): ControlReading[] {
  const found = /Controls: (.*?)\.(?= Notes: |\n|$)/.exec(prompt)
  if (!found) return []
  return found[1]
    .split('; ')
    .map((part) => /^(.+?) \(([^)]+)\) = (.*)$/.exec(part.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ name: m[1], type: m[2], value: m[3] }))
}

export function controlNamed(prompt: string, name: string): ControlReading | undefined {
  return parseControls(prompt).find((c) => c.name.toLowerCase() === name.toLowerCase())
}

/**
 * Live: ask a throwaway question in a new chat and read the Controls line from the prompt. A new chat is
 * needed because chat-core sends an unchanged context preamble only once per thread. Retries while the
 * line is empty (Sigma re-delivers variables after a turn, so a control can briefly read as not yet received).
 */
export async function liveControls(page: Page, ext: Ext, capture: AgentRunCapture, attempts = 3): Promise<ControlReading[]> {
  let found: ControlReading[] = []
  for (let i = 0; i < attempts && !found.length; i++) {
    if (i) {
      await expect(ext.getByRole('button', { name: /Stop/ })).toHaveCount(0, { timeout: 180_000 })
      await page.waitForTimeout(3_000)
    }
    await newChat(ext)
    const before = capture.bodies.length
    await ask(page, ext, 'status check')
    await expectPromptCaptured(capture, before)
    found = parseControls(capture.lastPrompt())
  }
  return found
}

async function expectPromptCaptured(capture: AgentRunCapture, before: number): Promise<void> {
  const deadline = Date.now() + 30_000
  while (capture.bodies.length <= before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
  if (capture.bodies.length <= before) throw new Error('the plugin never sent an agent request')
}

/** Harness: the fake workbook's current state of a control slot. */
export function harnessControl(page: Page, slot: string): Promise<FakeVariable | undefined> {
  return page.evaluate((s) => (window as any).__fakeSigma.variable(s), slot)
}

export function harnessCalls(page: Page): Promise<FakeCall[]> {
  return page.evaluate(() => (window as any).__fakeSigma.calls as FakeCall[])
}

export async function harnessCallsTo(page: Page, method: string): Promise<unknown[][]> {
  return (await harnessCalls(page)).filter((c) => c.method === method).map((c) => c.args)
}
