import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type BrowserContext, type Frame, type Locator, type Page } from '@playwright/test'
import { EDGE_ORIGIN, STATE_DIR, USER_STATE_FILE, requireEnv } from './load-env.js'
import { PBI_URL, entraCredentials, entraTotpSecret, totpCode, visible } from './helpers/entra.js'
import { actionMarkdown, mockEdge, sseBody } from './helpers/agentMock.js'
import { ask, lastActionUi, visualFrame } from './helpers/embed.js'

// Docs screenshots for docs/powerbi/ as the signed-in Entra test user, against the real Superstore 360 report
// and the gateway org visual. Shots are clipped below the Service top bar (tenant, user and trial banner) and
// the device code is replaced before capture. See the e2e README "Docs capture".
const OUT = resolve(process.cwd(), 'docs/powerbi/images')
const PBIVIZ = resolve(process.cwd(), 'packages/powerbi/dist/snowflakeAgents.pbiviz')
/** Report canvas, ribbon and panes; excludes the left nav and the top bar. */
const REPORT_CLIP = { x: 68, y: 48, width: 1532, height: 827 }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' }

mkdirSync(OUT, { recursive: true })
const shot = (name: string) => resolve(OUT, name)

async function reportUrl(): Promise<string> {
  const env = requireEnv('PBI_TENANT_ID', 'PBI_CLIENT_ID', 'PBI_CLIENT_SECRET', 'PBI_WORKSPACE_ID')
  const t = await fetch(`https://login.microsoftonline.com/${env.PBI_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.PBI_CLIENT_ID, client_secret: env.PBI_CLIENT_SECRET, scope: 'https://analysis.windows.net/powerbi/api/.default' }),
  }).then((r) => r.json() as Promise<{ access_token: string }>)
  const list = await fetch(`https://api.powerbi.com/v1.0/myorg/groups/${env.PBI_WORKSPACE_ID}/reports`, { headers: { authorization: `Bearer ${t.access_token}` } })
    .then((r) => r.json() as Promise<{ value: Array<{ id: string; name: string }> }>)
  const report = list.value.find((x) => x.name === 'Superstore 360')
  if (!report) throw new Error('Superstore 360 not found in PBI_WORKSPACE_ID; run examples/superstore-360/powerbi/publish-report.mjs')
  return `${PBI_URL}/groups/${env.PBI_WORKSPACE_ID}/reports/${report.id}/pg01Overview`
}

/** The visual's sandbox frame (Origin: null), once the chat shell has mounted. */
async function sandbox(page: Page): Promise<Frame> {
  let f: Frame | undefined
  await expect.poll(async () => {
    f = page.frames().find((x) => x.url().includes('cvSandbox'))
    return !!f && (await f.locator('#root').count()) > 0
  }, { timeout: 120_000 }).toBe(true)
  return f!
}

/** Open the report and dismiss the "Confirm Navigation" prompt Power BI raises for the visual's launchUrl. */
async function openReport(page: Page): Promise<Frame> {
  await page.goto(await reportUrl())
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  if (await visible(cancel, 90_000)) await cancel.click().catch(() => {})
  // Earlier write-back runs persist filters for the user; reset so the overview shows every category.
  const reset = page.getByRole('button', { name: /reset to default/i }).first()
  if (await visible(reset, 10_000) && await reset.isEnabled()) {
    await reset.click()
    await page.getByRole('button', { name: /^reset$/i }).last().click({ timeout: 10_000 }).catch(() => {})
    if (await visible(cancel, 15_000)) await cancel.click().catch(() => {})
  }
  return sandbox(page)
}

async function visualClip(f: Frame) {
  const box = await (await f.frameElement()).boundingBox()
  if (!box) throw new Error('visual frame has no box')
  return box
}

async function visualShot(page: Page, f: Frame, name: string): Promise<void> {
  await page.mouse.move(5, 5)
  await page.waitForTimeout(800)
  await page.screenshot({ path: shot(name), clip: await visualClip(f) })
}

/** Approve the device code at microsoft.com/device as the Entra test user. Never screenshotted. */
async function approveDeviceCode(context: BrowserContext, code: string): Promise<void> {
  const dev = await context.newPage()
  await dev.goto('https://login.microsoft.com/device')
  const box = dev.locator('input[name="otc"]').or(dev.getByRole('textbox')).first()
  await box.waitFor({ timeout: 30_000 })
  await box.fill(code)
  await dev.getByRole('button', { name: /next/i }).click()
  for (let i = 0; i < 10; i++) {
    await dev.waitForTimeout(3000)
    const body = (await dev.locator('body').innerText().catch(() => '')).slice(0, 400)
    if (/close this window|you have signed in/i.test(body)) break
    const pick = dev.locator('[data-test-id]').filter({ hasText: '@' }).first()
    if (await pick.count()) { await pick.click(); continue }
    const email = dev.getByRole('textbox', { name: /email|phone/i }).first()
    if (await email.isVisible().catch(() => false)) { await email.fill(entraCredentials().user); await dev.getByRole('button', { name: /next/i }).click(); continue }
    const pw = dev.getByRole('textbox', { name: /password/i }).first()
    if (await pw.isVisible().catch(() => false)) { await pw.fill(entraCredentials().password); await dev.getByRole('button', { name: /sign in/i }).click(); continue }
    const otc = dev.locator('input[name="otc"]')
    if (await otc.isVisible().catch(() => false) && /verification|code/i.test(body) && !/enter code to allow/i.test(body)) {
      await otc.fill(totpCode(entraTotpSecret()))
      await dev.getByRole('button', { name: /verify|next/i }).first().click()
      continue
    }
    const cont = dev.getByRole('button', { name: /^(continue|accept|yes|approve)$/i }).first()
    if (await cont.isVisible().catch(() => false)) { await cont.click(); continue }
  }
  await dev.close()
}

/** Wait for the thread the visual reopens from its saved properties, then start a new chat so the shot has no old turns. */
async function newChat(f: Frame): Promise<void> {
  const turns = f.locator('.turn-user')
  await expect.poll(() => turns.count(), { timeout: 20_000 }).toBeGreaterThan(0).catch(() => {})
  if (!(await turns.count())) return
  await f.getByRole('button', { name: 'History' }).first().click()
  await f.locator('button.new-chat-btn').click({ timeout: 10_000 })
  await expect(turns).toHaveCount(0, { timeout: 10_000 })
}

/** Wait until the latest assistant turn stops growing. */
async function answerSettled(f: Frame, timeout = 150_000): Promise<string> {
  const turn = f.locator('.turn-assistant').last()
  await turn.waitFor({ timeout: 60_000 })
  let last = ''
  let stable = 0
  const end = Date.now() + timeout
  while (Date.now() < end) {
    await f.page().waitForTimeout(2000)
    const now = (await turn.innerText().catch(() => '')).trim()
    stable = now === last && now.length > 20 ? stable + 1 : 0
    last = now
    if (stable >= 3 && (await f.getByRole('button', { name: 'Send' }).count())) return now
  }
  return last
}

/** Ask with a scripted agent reply carrying one action; Power BI still runs the action. */
async function mockedAction(context: BrowserContext, f: Frame, prompt: string, action: Record<string, unknown>, lead: string): Promise<Locator> {
  const run = `${EDGE_ORIGIN}/api/agent/run`
  const handler = (route: import('@playwright/test').Route) => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: CORS })
    : route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sseBody(actionMarkdown(action, lead)) })
  const before = await f.locator('.turn-assistant').count()
  await context.route(run, handler)
  await ask(f, prompt)
  await expect(f.locator('.turn-assistant')).toHaveCount(before + 1, { timeout: 60_000 })
  const ui = lastActionUi(f).first()
  await expect(ui).toBeVisible({ timeout: 60_000 })
  await expect(ui).not.toHaveText(/Applying/i, { timeout: 60_000 })
  await context.unroute(run, handler)
  return ui
}

/** Write-back from a live prompt; if the live ceiling or agent produces no action, replay the action from a mocked run. */
async function liveOrMockedAction(context: BrowserContext, f: Frame, prompt: string, action: Record<string, unknown>, lead: string): Promise<Locator> {
  const before = await f.locator('.turn-assistant').count()
  await ask(f, prompt)
  await answerSettled(f)
  const ui = lastActionUi(f).first()
  if ((await f.locator('.turn-assistant').count()) > before && (await visible(ui, 5_000))) return ui
  console.log(`no live action for "${prompt}"; replaying a mocked agent reply`)
  return mockedAction(context, f, prompt, action, lead)
}

test.describe('live report (gateway sign-in, answer, write-back, edit mode)', () => {
  test('capture', async ({ browser }) => {
    test.setTimeout(900_000)
    // Own context so only this test records video (the write-back GIF source).
    const size = { width: 1600, height: 900 }
    const context = await browser.newContext({ storageState: USER_STATE_FILE, viewport: size, recordVideo: { dir: resolve(STATE_DIR, 'video'), size } })
    const page = await context.newPage()
    const t0 = Date.now()
    const marks: Record<string, number> = {}
    const mark = (k: string) => { marks[k] = (Date.now() - t0) / 1000 }

    const f = await openReport(page)
    const prompt = f.getByText(/enter code/i).first()
    await prompt.waitFor({ timeout: 60_000 })
    const code = ((await prompt.textContent()) ?? '').match(/code\s+(\S+)\s+at/)?.[1] ?? ''
    expect(code, 'device code in the sign-in prompt').not.toBe('')
    await f.evaluate((c) => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue?.includes(c)) n.nodeValue = n.nodeValue.split(c).join('ABCD1234')
    }, code)
    await visualShot(page, f, 'powerbi-gateway-signin.png')

    await approveDeviceCode(context, code)
    await page.bringToFront()
    await f.getByTestId('lexical-composer-input').waitFor({ timeout: 90_000 })
    // Reset to default does not clear filters the visual applied in an earlier run; clear them through the visual,
    // after the saved thread has reopened (it replaces any turn asked before it loads).
    await newChat(f)
    await mockedAction(context, f, 'Clear the filters', { action: 'clearFilter' }, 'Clearing the report filters.')
    await page.waitForTimeout(3000)
    await newChat(f)
    await page.waitForTimeout(4000)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: shot('powerbi-sample-overview.png'), clip: REPORT_CLIP })

    await ask(f, 'What are total sales and profit by region?')
    await answerSettled(f)
    await visualShot(page, f, 'powerbi-chat-answer.png')

    const SOUTH = { action: 'applyFilter', field: 'Region', values: ['South'] }
    const DISCOUNT = { action: 'changeParameter', parameter: 'Discount', value: 0.2 }
    const CLEAR = { action: 'clearFilter' }
    const filter = await liveOrMockedAction(context, f, 'Filter the report to the South region', SOUTH, 'Filtering the report to the South region.')
    await expect(filter).not.toHaveText(/Applying/i, { timeout: 60_000 })
    await page.waitForTimeout(4000)
    // Filters and parameter changes run without a Confirm click; only openUrl asks.
    const param = await liveOrMockedAction(context, f, 'Set the discount to 20%', DISCOUNT, 'Setting the Discount what-if parameter to 20%.')
    await expect(param).not.toHaveText(/Applying/i, { timeout: 60_000 })
    await page.waitForTimeout(5000)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: shot('powerbi-writeback-applied.png'), clip: REPORT_CLIP })

    // GIF: scripted replies keep it short (no agent thinking time); Power BI applies each action for real.
    await mockedAction(context, f, 'Clear the filters', CLEAR, 'Clearing the report filters.')
    await newChat(f)
    await page.waitForTimeout(4000)
    mark('gifStart')
    await mockedAction(context, f, 'Filter the report to the South region', SOUTH, 'Filtering the report to the South region.')
    await page.waitForTimeout(4000)
    await mockedAction(context, f, 'Set the discount to 20%', DISCOUNT, 'Setting the Discount what-if parameter to 20%.')
    await page.waitForTimeout(5000)
    mark('gifEnd')
    // Leave the shared report unfiltered for the viewer (Power BI keeps applied filters between sessions).
    await mockedAction(context, f, 'Clear the filters', CLEAR, 'Clearing the report filters.')
    await page.waitForTimeout(3000)

    // Edit mode last: the Build and Format panes for the selected visual.
    // The view-mode ribbon has a "Viewing" mode menu rather than an Edit button.
    const viewing = page.getByRole('button', { name: /^viewing/i }).first()
    if (await visible(viewing, 15_000)) {
      await viewing.click()
      await page.getByRole('menuitem', { name: /^editing/i }).or(page.getByRole('option', { name: /^editing/i })).or(page.getByText(/^Editing$/)).first().click()
      await page.waitForTimeout(8000)
      // Edit mode reloads the visual from the saved report, which reopens an older thread.
      await newChat(await visualFrame(page))
      // The visual-container element has no box; select through the .visualContainer that holds the sandbox iframe.
      // Hover first so Power BI arms the selection, then click the corner (a click inside the iframe does not select).
      const container = page.locator('.visualContainer').filter({ has: page.locator('iframe.visual-sandbox') }).last()
      const box = await container.boundingBox()
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.waitForTimeout(800)
        await page.mouse.click(box.x + 4, box.y + 4)
      }
      await page.waitForTimeout(3000)
      await page.mouse.move(5, 5)
      await page.screenshot({ path: shot('powerbi-bind-fields.png'), clip: REPORT_CLIP })
      const format = page.getByRole('tab', { name: 'Format visual' }).first()
      if (await visible(format, 10_000)) {
        await format.click()
        await page.waitForTimeout(2000)
        for (const card of ['Agent', 'Context sent to agent', 'Agent actions']) {
          const header = page.getByRole('button', { name: card, exact: true }).first()
          if (await visible(header, 5_000)) { await header.click(); await page.waitForTimeout(800) }
        }
        await page.mouse.move(5, 5)
        await page.screenshot({ path: shot('powerbi-format-pane.png'), clip: REPORT_CLIP })
      } else console.log('format pane tab not found')
    } else console.log('Viewing mode menu not found (does the test user have edit rights on the workspace?)')

    writeFileSync(resolve(STATE_DIR, 'gif-marks.json'), JSON.stringify(marks))
    await page.close()
    await page.video()?.saveAs(resolve(STATE_DIR, 'live.webm'))
    await context.close()
  })
})

test('admin portal: add organizational visual', async ({ page }) => {
  await page.goto(`${PBI_URL}/admin-portal/organizationVisuals`)
  const add = page.getByRole('button').filter({ hasText: /^Add visual$/ }).first()
  await add.waitFor({ timeout: 60_000 })
  await add.click()
  await page.getByText(/from a file/i).first().click()
  const file = page.locator('input[type=file][accept*="pbiviz"]').first()
  await file.waitFor({ state: 'attached', timeout: 30_000 })
  await file.setInputFiles(PBIVIZ)
  const name = page.getByRole('textbox', { name: /visual name|name/i }).first()
  if (await visible(name, 5_000)) await name.fill('Snowflake Agent')
  await page.waitForTimeout(2000)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: shot('powerbi-admin-upload.png'), clip: REPORT_CLIP })
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
})

// Troubleshooting errors in the real visual: the edge origin is intercepted so each failure is deterministic.
test.describe('error states (edge mocked)', () => {
  async function gateway(context: BrowserContext, start: number, poll: number, body: unknown = {}): Promise<void> {
    await mockEdge(context, { reply: 'Total sales by region: Central, North and South.' })
    const json = (s: number, b: unknown) => ({ status: s, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(b) })
    await context.route(`${EDGE_ORIGIN}/session/**`, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
      if (route.request().url().endsWith('/session/start')) {
        return route.fulfill(start === 200
          ? json(200, { deviceCode: 'mock', userCode: 'ABCD1234', verificationUri: 'https://microsoft.com/devicelogin', expiresIn: 900, interval: 1 })
          : json(start, { error: 'not_found' }))
      }
      return route.fulfill(json(poll, body))
    })
  }
  const SIGNED_IN = { edgeSession: 'mock-session', expiresIn: 3600 }

  async function sseError(context: BrowserContext, code: string, message: string): Promise<void> {
    await context.route(`${EDGE_ORIGIN}/api/agent/run`, (route) => route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: `event: error\ndata: ${JSON.stringify({ code, message, request_id: 'req-docs' })}\n\n` }))
  }

  const cases: Array<{ name: string; text: RegExp; setup: (c: BrowserContext) => Promise<void>; prompt?: boolean }> = [
    { name: 'powerbi-error-gateway-disabled.png', text: /Gateway sign-in is not enabled/i, setup: (c) => gateway(c, 404, 404) },
    { name: 'powerbi-error-signin-declined.png', text: /declined, expired or your account has no access/i, setup: (c) => gateway(c, 200, 403, { error: 'access_denied' }) },
    { name: 'powerbi-error-signin-failed.png', text: /Sign-in failed \(502\)/i, setup: (c) => gateway(c, 200, 502, { error: 'upstream' }) },
    {
      name: 'powerbi-error-network-policy.png', text: /network policy is blocking/i, prompt: true,
      setup: async (c) => { await gateway(c, 200, 200, SIGNED_IN); await sseError(c, 'network_policy_blocked', 'Network policy is required.') },
    },
    {
      name: 'powerbi-error-agent-forbidden.png', text: /do not have access to that resource/i, prompt: true,
      setup: async (c) => { await gateway(c, 200, 200, SIGNED_IN); await sseError(c, 'agent_forbidden', 'Insufficient privileges to operate on agent.') },
    },
  ]
  for (const c of cases) {
    test(c.name, async ({ page, context }) => {
      await c.setup(context)
      let f = await openReport(page)
      if (c.prompt) {
        // The sandbox frame can be replaced after sign-in; find the one that holds the composer.
        f = await visualFrame(page)
        await ask(f, 'What are total sales by region?')
      }
      await expect(f.getByText(c.text).first()).toBeVisible({ timeout: 90_000 })
      await visualShot(page, f, c.name)
    })
  }
})
