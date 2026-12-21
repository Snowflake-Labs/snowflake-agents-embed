/** Live helpers: open the deployed bridge page, ask, wait, and script the agent's reply when a test needs a fixed fence. */
import { expect, type FrameLocator, type Page, type Request } from '@playwright/test'
import { bridgeUrl, edgeUrl } from '../load-env.js'
import { sseBody } from '../harness/sse.js'

export const ALL_KINDS = 'openRecord,openList,openUrl,addWorkNote,addComment,updateField,createRecord'

export const composer = (app: FrameLocator) =>
  app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).or(app.getByLabel('Message')).first()

/** Open the bridge page with `params` (table, sys_id, fields, kinds, updatable, create, surface...) and wait until the chat is signed in. */
export async function openBridge(page: Page, params: Record<string, string | undefined>): Promise<FrameLocator> {
  const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 90_000 })
  await page.goto(bridgeUrl(params), { waitUntil: 'domcontentloaded' })
  const app = page.frameLocator('iframe.sfa-frame').first()
  await expect(composer(app)).toBeVisible({ timeout: 90_000 })
  await ready
  return app
}

/** Ask and return the /api/agent/run request the SPA sent. */
export async function ask(page: Page, app: FrameLocator, text: string): Promise<Request> {
  const sent = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/agent/run' && r.method() === 'POST', { timeout: 60_000 })
  await composer(app).click()
  await composer(app).fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  return sent
}

export async function waitDone(app: FrameLocator, timeout = 150_000) {
  const turn = app.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout })
  return turn
}

/**
 * Replace the agent's answer with `markdown` (a fixed servicenow-action fence) at the edge origin. The
 * fence then runs the real path: SPA → bridge page → Scripted REST → GlideRecordSecure on the instance.
 */
export async function scriptReply(page: Page, markdown: string): Promise<void> {
  const edge = edgeUrl()
  await page.route((u) => u.origin === edge && u.pathname === '/api/agent/run', (r) =>
    r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: sseBody(markdown) }))
}

/** Click Confirm on the last write-back chip and return the status text it settles on. */
export async function confirmLast(app: FrameLocator): Promise<string> {
  const chip = app.locator('.writeback-action-chip').last()
  await chip.getByRole('button', { name: 'Confirm' }).click()
  const status = app.locator('.writeback-action-status').last()
  await expect(status).not.toContainText('Applying', { timeout: 30_000 })
  return (await status.textContent()) ?? ''
}
