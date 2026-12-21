import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test'
import { AUTH_FILE, WORKER_ORIGIN, isOauthMode, liveSkipReason, loadRepoEnv, sigmaOrigin, workbookUrl } from './load-env.js'
import { actionMarkdown, mockAgentRun, overrideCeiling, overrideContextSettings, serveLocalDist } from './helpers/agentMock.js'
import { ask, frameMatchingWorker, lastActionUi, newChat, openWorkbook, skipIfSessionExpired, workerHost, type Ext } from './helpers/extension.js'

loadRepoEnv()

// Docs screenshots for docs/sigma/ against the live test workbook, as the saved Sigma session
// (apps/sigma/e2e/save-session.sh). Read-only towards Sigma: nothing is saved to the workbook, and control
// changes live only in this viewing session. Error states come from routes on the edge origin, never from
// changing Sigma. Tenant details are masked in every frame before each shot. See sigma-install.md Appendix B.
const OUT = resolve(process.cwd(), 'docs/sigma/images')
/** Gitignored scratch for the write-back GIF source (video + marks). */
const STATE_DIR = resolve(process.cwd(), 'apps/sigma/e2e/.auth/capture')
/** Below Sigma's top bar (org name, user avatar). */
const TOP_BAR = 44
const ALLOW_WRITEBACK = { allowWriteback: true, writebackKinds: ['setControl', 'clearControl'] }
const REGION = { action: 'setControl', control: 'Region', values: ['North', 'South'] }

mkdirSync(OUT, { recursive: true })
const shot = (name: string) => resolve(OUT, name)

test.beforeEach(() => {
  const why = liveSkipReason()
  test.skip(Boolean(why), why ?? '')
})

/** Literal strings and patterns to replace with placeholders; built from env so no tenant value is in the repo. */
function maskRules(): Array<[string, string]> {
  const rules: Array<[string, string]> = [
    ['[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}', 'analyst@example.com'],
    ['[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*\\.snowflakecomputing\\.com', 'account.snowflakecomputing.com'],
    ['[A-Za-z0-9-]+\\.snowflakecomputing\\.app', 'ingress.snowflakecomputing.app'],
    // Sigma's own Assistant panel greets the signed-in user by first name.
    ['\\bWelcome, [^\\s,.!]+', 'Welcome, Analyst'],
  ]
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  rules.push([escape(workerHost()), 'your-edge.example.com'])
  const org = orgSlug()
  if (org) rules.push([`\\b${escape(org)}\\b`, 'example-org'])
  return rules
}

/** The Sigma org slug: the first path segment of the workbook URL. */
function orgSlug(): string | undefined {
  try {
    return new URL(workbookUrl()).pathname.split('/').filter(Boolean)[0]
  } catch {
    return undefined
  }
}

/** Replace tenant text in the page and every frame it can reach (cross-origin frames are skipped). */
async function mask(page: Page): Promise<void> {
  const rules = maskRules()
  for (const f of page.frames()) {
    await f.evaluate((rs) => {
      const res = rs.map(([p, r]) => [new RegExp(p, 'gi'), r] as const)
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        let v = n.nodeValue ?? ''
        for (const [re, r] of res) v = v.replace(re, r)
        if (v !== n.nodeValue) n.nodeValue = v
      }
      for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
        const input = el as HTMLInputElement
        for (const [re, r] of res) input.value = input.value.replace(re, r)
      }
    }, rules).catch(() => undefined)
  }
}

async function frameBox(page: Page) {
  const f = frameMatchingWorker(page)
  const box = f ? await (await f.frameElement()).boundingBox() : null
  if (!box) throw new Error('plugin frame has no box')
  return box
}

/** The workbook canvas below Sigma's top bar. */
function canvasClip(page: Page) {
  const size = page.viewportSize() ?? { width: 1400, height: 900 }
  return { x: 0, y: TOP_BAR, width: size.width, height: size.height - TOP_BAR }
}

async function pluginShot(page: Page, name: string): Promise<void> {
  await page.mouse.move(5, 5)
  await page.waitForTimeout(800)
  await mask(page)
  await page.screenshot({ path: shot(name), clip: await frameBox(page) })
}

/** Close Sigma's own Assistant panel (it covers the canvas) and scroll the canvas back to its controls. */
async function tidyCanvas(page: Page): Promise<void> {
  const assistant = page.getByTestId('header-ai-button')
  const close = page.getByRole('button', { name: 'Close', exact: true })
  if (await close.first().isVisible().catch(() => false)) await close.first().click({ timeout: 3000 }).catch(() => undefined)
  else if (await assistant.getAttribute('aria-pressed', { timeout: 3000 }).catch(() => null) === 'true') await assistant.click({ timeout: 3000 }).catch(() => undefined)
  // Wheel over the controls row, outside the plugin frame (which would take the scroll).
  await page.mouse.move(300, TOP_BAR + 40)
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -2000)
  await page.waitForTimeout(500)
}

async function canvasShot(page: Page, name: string, tidy = true): Promise<void> {
  if (tidy) await tidyCanvas(page)
  await page.mouse.move(5, 5)
  await page.waitForTimeout(800)
  await mask(page)
  await page.screenshot({ path: shot(name), clip: canvasClip(page) })
}

/** Wait until the latest assistant turn stops growing. */
async function answerSettled(ext: Ext, page: Page, timeout = 150_000): Promise<string> {
  const turn = ext.locator('.turn-assistant').last()
  await turn.waitFor({ timeout: 60_000 })
  let last = ''
  let stable = 0
  const end = Date.now() + timeout
  while (Date.now() < end) {
    await page.waitForTimeout(2000)
    const now = (await turn.innerText().catch(() => '')).trim()
    stable = now === last && now.length > 20 ? stable + 1 : 0
    last = now
    if (stable >= 3 && (await ext.getByRole('button', { name: 'Send' }).count())) return now
  }
  return last
}

/** Ask, and wait for the auto-applied action to settle. The agent reply is whatever `mockAgentRun` serves. */
async function actionTurn(page: Page, ext: Ext, prompt: string): Promise<Locator> {
  await ask(page, ext, prompt)
  const ui = lastActionUi(ext).first()
  await expect(ui).toBeVisible({ timeout: 60_000 })
  await expect(ui).not.toHaveText(/Preparing|Applying|Clearing/i, { timeout: 60_000 })
  return ui
}

async function visible(l: Locator, timeout: number): Promise<boolean> {
  return l.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false)
}

test.describe('live workbook (sign-in, answer, write-back)', () => {
  test('capture', async ({ browser }) => {
    test.setTimeout(900_000)
    // Own context so only this test records video (the write-back GIF source).
    mkdirSync(STATE_DIR, { recursive: true })
    const size = { width: 1400, height: 900 }
    const context = await browser.newContext({ storageState: AUTH_FILE, viewport: size, ignoreHTTPSErrors: true, recordVideo: { dir: resolve(STATE_DIR, 'video'), size } })
    const page = await context.newPage()
    const t0 = Date.now()
    const marks: Record<string, number> = {}
    const mark = (k: string) => { marks[k] = (Date.now() - t0) / 1000 }
    await serveLocalDist(page)

    if (isOauthMode()) {
      // Open without the saved sid so the plugin shows its sign-in prompt, then shoot the popup.
      const ext = await openWorkbook(page, workbookUrl(), { injectOauthSid: false })
      const retry = ext.locator('.auth-error button')
      if (await visible(retry, 10_000)) {
        const popupPromise = context.waitForEvent('page', { timeout: 30_000 })
        await retry.first().click()
        const popup = await popupPromise
        await popup.waitForLoadState('domcontentloaded').catch(() => undefined)
        // The Snowflake login page renders behind a spinner; wait for the form.
        await popup.getByRole('button', { name: /sign in/i }).first().waitFor({ timeout: 30_000 }).catch(() => undefined)
        await popup.waitForTimeout(1000)
        await mask(popup)
        await popup.screenshot({ path: shot('sigma-signin-popup.png') })
        await popup.close()
      } else console.log('already signed in; no sign-in prompt to capture')
    }

    const ext = await openWorkbook(page, workbookUrl())
    await skipIfSessionExpired(page)
    await newChat(ext)
    await page.waitForTimeout(3000)
    await canvasShot(page, 'sigma-workbook-overview.png')
    await pluginShot(page, 'sigma-plugin-ready.png')

    await ask(page, ext, 'What are total sales and profit by region?')
    await answerSettled(ext, page)
    await pluginShot(page, 'sigma-chat-answer.png')

    // Write-back with a scripted agent reply (no LLM wait, deterministic); Sigma applies the control change for real.
    // Ceiling and author toggle are patched for this page only; nothing is saved.
    await overrideCeiling(page, ALLOW_WRITEBACK)
    await overrideContextSettings(page, { writeback: true })
    await mockAgentRun(page, actionMarkdown(REGION, 'Filtering the workbook to the North and South regions.'))
    const live = await openWorkbook(page, workbookUrl())
    await newChat(live)
    await page.waitForTimeout(3000)
    mark('gifStart')
    await actionTurn(page, live, 'Show only the North and South regions')
    await page.waitForTimeout(5000)
    mark('gifEnd')
    await canvasShot(page, 'sigma-writeback-applied.png')
    // Put the control back (the latest route wins).
    await mockAgentRun(page, actionMarkdown({ action: 'clearControl', control: 'Region' }, 'Clearing the Region control.'))
    await actionTurn(page, live, 'Clear the Region control')

    writeFileSync(resolve(STATE_DIR, 'gif-marks.json'), JSON.stringify(marks))
    await page.close()
    await page.video()?.saveAs(resolve(STATE_DIR, 'live.webm'))
    await context.close()
  })
})

// Optional, needs edit rights: open the editor panel (Edit, then select the plugin element). Nothing is
// changed or published; the run leaves the workbook without saving. Off unless SIGMA_CAPTURE_EDITOR=1.
test('editor panel (best effort)', async ({ page }) => {
  test.skip(process.env.SIGMA_CAPTURE_EDITOR !== '1', 'set SIGMA_CAPTURE_EDITOR=1')
  await serveLocalDist(page)
  await openWorkbook(page, workbookUrl())
  await skipIfSessionExpired(page)
  await page.waitForTimeout(3000)
  await tidyCanvas(page)
  const edit = page.getByTestId('ee-edit')
  if (!(await visible(edit, 15_000))) test.skip(true, 'Edit button not found (does the saved session have edit rights on the workbook?)')
  await edit.first().click()
  await page.waitForTimeout(6000)
  const box = await frameBox(page).catch(() => null)
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + 4)
    await page.waitForTimeout(800)
    await page.mouse.click(box.x + box.width / 2, box.y + 4)
  }
  await page.waitForTimeout(3000)
  await canvasShot(page, 'sigma-editor-panel.png', false)
})

test('admin: custom plugins page (best effort)', async ({ page }) => {
  const org = orgSlug()
  test.skip(!org, 'no org slug in SIGMA_WORKBOOK_URL')
  await page.goto(`${sigmaOrigin()}/${org}/admin/plugins`, { waitUntil: 'domcontentloaded' })
  await skipIfSessionExpired(page)
  const heading = page.getByText(/custom plugins|plugins/i).first()
  if (!(await visible(heading, 30_000))) test.skip(true, 'no access to the Sigma admin plugins page')
  await page.waitForTimeout(3000)
  await canvasShot(page, 'sigma-admin-custom-plugins.png', false)
})

// Troubleshooting errors in the real plugin. Each failure is made deterministic with a route on the edge
// origin or an init script in the plugin frame. Sigma itself is never changed.
test.describe('error states (edge mocked)', () => {
  const edge = (path: string) => `${WORKER_ORIGIN}${path}`

  async function sseError(page: Page, code: string, message: string): Promise<void> {
    await page.context().route(edge('/api/agent/run'), (route) => route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `event: error\ndata: ${JSON.stringify({ code, message, request_id: 'req-docs' })}\n\n`,
    }))
  }

  async function askAndShoot(page: Page, text: RegExp, name: string): Promise<void> {
    const ext = await openWorkbook(page, workbookUrl())
    await newChat(ext)
    await ask(page, ext, 'What are total sales by region?')
    await expect(ext.getByText(text).first()).toBeVisible({ timeout: 90_000 })
    await pluginShot(page, name)
  }

  test('sigma-error-popup-blocked.png', async ({ page }) => {
    test.skip(!isOauthMode(), 'the sign-in popup exists only in the OAuth modes')
    const host = workerHost()
    await page.addInitScript((h) => { if (location.host === h) window.open = () => null }, host)
    const ext = await openWorkbook(page, workbookUrl(), { injectOauthSid: false })
    await ext.locator('.auth-error button').first().click()
    await expect(ext.getByText(/popup was blocked/i).first()).toBeVisible({ timeout: 30_000 })
    await pluginShot(page, 'sigma-error-popup-blocked.png')
  })

  test('sigma-error-signin-failed.png', async ({ page }) => {
    if (isOauthMode()) {
      await page.context().route(edge('/oauth/init'), (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"upstream"}' }))
      const ext = await openWorkbook(page, workbookUrl(), { injectOauthSid: false })
      await ext.locator('.auth-error button').first().click()
      // The popup opens before /oauth/init fails, then closes.
      await expect(ext.getByText(/could not start sign-in/i).first()).toBeVisible({ timeout: 30_000 })
    } else {
      await page.context().route(edge('/session/service'), (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"upstream"}' }))
      await page.goto(workbookUrl(), { waitUntil: 'domcontentloaded' })
      await skipIfSessionExpired(page)
      await expect.poll(() => Boolean(frameMatchingWorker(page)), { timeout: 90_000 }).toBe(true)
      await expect(frameMatchingWorker(page)!.getByText(/could not connect/i).first()).toBeVisible({ timeout: 90_000 })
    }
    await pluginShot(page, 'sigma-error-signin-failed.png')
  })

  test('sigma-error-ip-not-allowed.png', async ({ page }) => {
    // What the plugin shows when the PAT user's network policy blocks a Cloudflare egress IP (SG7). An SSE error
    // with a code shows Snowflake's message; a bare 401 would read as an expired session and trigger a remint.
    await sseError(page, 'ip_not_allowed', 'Incoming request with IP/Token 104.16.0.1 is not allowed to access Snowflake.')
    await askAndShoot(page, /is not allowed/i, 'sigma-error-ip-not-allowed.png')
  })

  test('sigma-error-network-policy.png', async ({ page }) => {
    await sseError(page, 'network_policy_blocked', 'Network policy is required.')
    await askAndShoot(page, /network policy is blocking/i, 'sigma-error-network-policy.png')
  })

  test('sigma-error-agent-forbidden.png', async ({ page }) => {
    await sseError(page, 'agent_forbidden', 'Insufficient privileges to operate on agent.')
    await askAndShoot(page, /do not have access to that resource/i, 'sigma-error-agent-forbidden.png')
  })

  test('sigma-error-blank-plugin.png', async ({ page }) => {
    // What an edge whose frame-ancestors omits the Sigma origin looks like (SG15).
    const origin = new URL(WORKER_ORIGIN).origin
    await page.context().route((url) => url.origin === origin && (url.pathname === '/' || url.pathname === '/index.html'), (route) => route.fulfill({
      status: 200, contentType: 'text/html', headers: { 'content-security-policy': "frame-ancestors 'none'" }, body: '<!doctype html><title>blocked</title>',
    }))
    await page.goto(workbookUrl(), { waitUntil: 'domcontentloaded' })
    await skipIfSessionExpired(page)
    await page.waitForTimeout(15_000)
    await canvasShot(page, 'sigma-error-blank-plugin.png')
  })

  test('sigma-error-writeback-not-confirmed.png', async ({ page }) => {
    // Sigma applies the write but its variable update is dropped in the plugin frame, so the plugin cannot confirm it (SG14).
    const host = workerHost()
    await page.addInitScript((h) => {
      if (location.host !== h) return
      window.addEventListener('message', (e) => {
        const d = e.data as { type?: string } | undefined
        if ((window as unknown as { __dropVariableUpdates?: boolean }).__dropVariableUpdates && d?.type === 'wb:plugin:variable:update') e.stopImmediatePropagation()
      }, true)
    }, host)
    await overrideCeiling(page, ALLOW_WRITEBACK)
    await overrideContextSettings(page, { writeback: true })
    await mockAgentRun(page, actionMarkdown(REGION, 'Filtering the workbook to the North and South regions.'))
    const ext = await openWorkbook(page, workbookUrl())
    await newChat(ext)
    const f = frameMatchingWorker(page) as Frame
    await f.evaluate(() => { (window as unknown as { __dropVariableUpdates?: boolean }).__dropVariableUpdates = true })
    const ui = await actionTurn(page, ext, 'Show only the North and South regions')
    await expect(ui).toHaveText(/did not confirm the change/i, { timeout: 30_000 })
    await pluginShot(page, 'sigma-error-writeback-not-confirmed.png')
  })
})
