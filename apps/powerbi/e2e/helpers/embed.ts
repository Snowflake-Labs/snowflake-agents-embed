import { expect, type Frame, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EMBED_FILE, HARNESS_ORIGIN } from '../load-env.js'

const E2E = resolve(process.cwd(), 'apps/powerbi/e2e')
const VISUAL_TYPE = 'snowflakeAgents'

/** Serve harness.html and powerbi.js from a fake https origin (the SDK needs a real origin). */
async function serveHarness(page: Page): Promise<void> {
  const lib = resolve(process.cwd(), 'node_modules/powerbi-client/dist/powerbi.js')
  const localLib = resolve(E2E, 'node_modules/powerbi-client/dist/powerbi.js')
  await page.context().route(`${HARNESS_ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/powerbi.js') {
      let body: Buffer
      try { body = readFileSync(localLib) } catch { body = readFileSync(lib) }
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    return route.fulfill({ contentType: 'text/html', body: readFileSync(resolve(E2E, 'harness.html')) })
  })
}

/** Find the frame that hosts the chat composer (the visual's sandbox iframe, nested in the report). */
export async function visualFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined
  await expect
    .poll(async () => {
      for (const f of page.frames()) {
        if (await f.getByTestId('lexical-composer-input').count().catch(() => 0)) { found = f; return true }
      }
      return false
    }, { timeout: 120_000, message: 'visual composer never rendered in any frame' })
    .toBe(true)
  return found!
}

export async function openReport(page: Page): Promise<Frame> {
  const cfg = JSON.parse(readFileSync(EMBED_FILE, 'utf8'))
  await serveHarness(page)
  await page.goto(`${HARNESS_ORIGIN}/`)
  await page.evaluate((c) => (window as any).__embed(c), cfg)
  await page.evaluate(() => (window as any).__loaded)
  return visualFrame(page)
}

export async function ask(frame: Frame, text: string): Promise<void> {
  const input = frame.getByTestId('lexical-composer-input')
  await input.click()
  await input.fill(text)
  const send = frame.getByRole('button', { name: 'Send' })
  await expect(send).toBeEnabled({ timeout: 10_000 })
  await send.click()
}

/** The action UI (chip, status or error) in the latest assistant turn. */
export function lastActionUi(frame: Frame): Locator {
  return frame.locator('.turn-assistant').last()
    .locator('.writeback-action-chip, .writeback-action-status, .writeback-action-error')
}

export async function askForAction(frame: Frame, prompt = 'please do it'): Promise<Locator> {
  await ask(frame, prompt)
  const ui = lastActionUi(frame).first()
  await expect(ui).toBeVisible({ timeout: 60_000 })
  return ui
}

export async function settled(ui: Locator): Promise<string> {
  await expect(ui).not.toHaveClass(/writeback-action-chip/, { timeout: 30_000 })
  await expect(ui).not.toHaveText(/Applying/i, { timeout: 60_000 })
  return (await ui.textContent()) ?? ''
}

/** Filters currently applied to the Snowflake Agent visual, via powerbi-client. */
export async function visualFilters(page: Page): Promise<any[]> {
  return page.evaluate(async (type) => {
    const report = (window as any).__report
    const pages = await report.getPages()
    const active = pages.find((p: any) => p.isActive) ?? pages[0]
    const visuals = await active.getVisuals()
    const v = visuals.find((x: any) => x.type === type || /snowflakeAgents/i.test(x.type))
    return v ? v.getFilters() : []
  }, VISUAL_TYPE)
}

/** Report-level filters (cross-filter scope), via powerbi-client. */
export async function reportFilters(page: Page): Promise<any[]> {
  return page.evaluate(() => (window as any).__report.getFilters())
}
