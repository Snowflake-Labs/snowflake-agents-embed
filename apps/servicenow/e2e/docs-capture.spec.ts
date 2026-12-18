import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Browser, type BrowserContextOptions, type FrameLocator, type Page } from '@playwright/test'
import { gotoHarness, harnessAsk, harnessComposer, installHarness, type HarnessOptions } from './harness/harness.js'
import { actionMarkdown } from './harness/sse.js'
import { scriptReply } from './live/chat.js'
import { createIncident, deleteRecord, journal, query } from './live/instance.js'
import { instanceUrl, scope, userCreds, type SnUser } from './load-env.js'

// Regenerates docs/servicenow/images/*. Run notes: apps/servicenow/e2e/README.md "Docs capture". Review every image before committing.
const OUT = resolve(process.cwd(), 'docs/servicenow/images')
const STATE = resolve(process.cwd(), 'apps/servicenow/e2e/.state')
mkdirSync(OUT, { recursive: true })
mkdirSync(STATE, { recursive: true })
const shot = (name: string) => resolve(OUT, `${name}.png`)

const errorShot = (page: Page, name: string) => page.screenshot({ path: shot(name), clip: { x: 0, y: 0, width: 520, height: 420 } })

// install + goto, not openHarness: an error state never reaches the signed-in composer openHarness waits for.
async function harness(page: Page, opts: HarnessOptions) {
  const h = await installHarness(page, opts)
  await gotoHarness(page)
  return h.app
}

test.describe('error states @errors', () => {
  test('sign-in refused by Snowflake (session 401)', async ({ page }) => {
    const app = await harness(page, { sessionStatus: 401 })
    await expect(app.getByText(/did not accept your ServiceNow sign-in/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'servicenow-error-sign-in')
  })

  test('instance not on the edge allowlist (session 403)', async ({ page }) => {
    const app = await harness(page, { sessionStatus: 403 })
    await expect(app.getByText(/refused this instance/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'servicenow-error-instance-refused')
  })

  test('scoped app could not sign a token', async ({ page }) => {
    const app = await harness(page, { jwt: null })
    await expect(app.getByText(/could not create a sign-in token/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'servicenow-error-jwt')
  })

  test('write-back kind outside the ceiling', async ({ page }) => {
    const app = await harness(page, {
      reply: actionMarkdown({ action: 'updateField', field: 'urgency', value: '1' }, 'I raised the urgency.'),
      ceiling: { allowWriteback: true, writebackKinds: ['openRecord'] },
    })
    await expect(harnessComposer(app)).toBeVisible({ timeout: 20_000 })
    await harnessAsk(app, 'Raise the urgency to high')
    await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 20_000 })
    await expect(app.getByText(/not allowed/i).first()).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1000)
    await errorShot(page, 'servicenow-error-writeback-denied')
  })
})

// Every product shot is the chat embedded where users meet it: the "Snowflake Agents" tab on a Service Operations
// Workspace record page, and the "Ask Snowflake" page in Employee Center. Real deployment names are masked.
const HIDE_IDENTITY = `
  .avatar-container, now-avatar, #user_info_dropdown, .user-menu, [data-id="userMenu"] { visibility: hidden !important; }
`

/** Real deployment names never reach a docs image: swap them for the placeholders the docs use. */
function placeholders(): Array<[string, string]> {
  const edge = new URL(process.env.SERVICENOW_EDGE_URL ?? 'https://x.invalid').host
  const inst = new URL(instanceUrl()).host
  const vendor = /^x_(\d+)_/.exec(scope())?.[1] ?? ''
  const out: Array<[string, string]> = [[edge, 'your-edge.example.com'], [inst, 'dev000000.service-now.com']]
  if (vendor) out.push([`x_${vendor}_`, 'x_1234567_'])
  return out
}

/** Full URLs that must not appear, even truncated by a list cell ("https://agents-embed-servi..."). */
function secretUrls(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  if (process.env.SERVICENOW_EDGE_URL) out.push([process.env.SERVICENOW_EDGE_URL.replace(/\/$/, ''), 'https://your-edge.example.com'])
  if (process.env.SERVICENOW_JWT_AUDIENCE) out.push([process.env.SERVICENOW_JWT_AUDIENCE.replace(/\/$/, ''), 'https://<org>-<account>.snowflakecomputing.com'])
  return out
}

async function mask(page: Page) {
  const pairs = placeholders()
  const urls = secretUrls()
  for (const frame of page.frames()) {
    await frame.evaluate(({ pairs, urls }: { pairs: Array<[string, string]>; urls: Array<[string, string]> }) => {
      const swap = (t: string) => {
        const bare = t.trim().replace(/(\.\.\.|\u2026)$/, '')
        for (const [url, placeholder] of urls) if (bare.length >= 12 && url.startsWith(bare)) return placeholder
        return pairs.reduce((acc, [a, b]) => acc.split(a).join(b), t)
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) n.nodeValue = swap(n.nodeValue ?? '')
      for (const el of Array.from(document.querySelectorAll('input, textarea')) as HTMLInputElement[]) el.value = swap(el.value)
    }, { pairs, urls }).catch(() => {})
  }
}

async function liveShot(page: Page, name: string) {
  await page.addStyleTag({ content: HIDE_IDENTITY }).catch(() => {})
  await mask(page)
  await page.waitForTimeout(1500)
  await page.screenshot({ path: shot(name) })
}

/** A fresh /login.do session (saved sessions idle out), optionally recording video. */
async function signedIn(browser: Browser, user: SnUser | 'admin', extra: BrowserContextOptions = {}): Promise<Page> {
  const creds = user === 'admin'
    ? { name: process.env.SN_ADMIN_USER ?? 'admin', password: process.env.SN_ADMIN_PASSWORD ?? '' }
    : userCreds(user)
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, ...extra })
  const page = await ctx.newPage()
  await page.goto(`${instanceUrl()}/login.do`)
  await page.locator('#user_name').fill(creds.name)
  await page.locator('#user_password').fill(creds.password)
  await page.locator('#sysverb_login').click()
  await expect(page).not.toHaveURL(/login(_cpw)?\.do/, { timeout: 90_000 })
  return page
}

const composer = (app: FrameLocator) =>
  app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).or(app.getByLabel('Message')).first()

/** The chat inside a bridge page frame (SOW tab or portal widget), signed in, its history sidebar collapsed. */
async function chatIn(page: Page, bridge: string): Promise<FrameLocator> {
  const app = page.frameLocator(bridge).frameLocator('iframe.sfa-frame')
  await expect(app.getByPlaceholder('Ask anything...').first()).toBeVisible({ timeout: 90_000 })
  await page.waitForTimeout(6000)
  await app.getByRole('button', { name: 'Collapse sidebar' }).click().catch(() => {})
  return app
}

async function ask(app: FrameLocator, text: string) {
  await composer(app).click()
  await composer(app).fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
}

const done = (app: FrameLocator, timeout: number) =>
  expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout })

/** Open a record in Service Operations Workspace and switch to the Snowflake Agents tab. */
async function sowTab(page: Page, table: string, sysId: string): Promise<FrameLocator> {
  await page.goto(`${instanceUrl()}/now/sow/record/${table}/${sysId}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('tab', { name: 'Snowflake Agents' }).click({ timeout: 90_000 })
  return chatIn(page, 'iframe[title="Snowflake Agents"]')
}

/** Demo-data incident INC0000060 (caller, assignee, history): the read-only shots. */
async function demoIncident(): Promise<string> {
  const rows = await query('incident', 'number=INC0000060', ['sys_id'])
  return rows[0]?.sys_id ?? createIncident('Unable to connect to email')
}

test.describe('live instance @live', () => {
  test('SOW: the Snowflake Agents tab on an incident, and an answer from its context', async ({ browser }) => {
    const page = await signedIn(browser, 'agent')
    const app = await sowTab(page, 'incident', await demoIncident())
    await liveShot(page, 'servicenow-sow-tab')
    await ask(app, 'Which incident am I looking at, and what is it about? Answer in one sentence.')
    await done(app, 180_000)
    await liveShot(page, 'servicenow-sow-context')
    await page.context().close()
  })

  test('SOW: a chart answer in the tab', async ({ browser }) => {
    const page = await signedIn(browser, 'agent')
    const app = await sowTab(page, 'incident', await demoIncident())
    await ask(app, 'Show total sales by category as a bar chart.')
    await done(app, 240_000)
    await expect(app.locator('.chart-artifact svg, .chart-artifact canvas').first()).toBeVisible({ timeout: 60_000 })
    await liveShot(page, 'servicenow-sow-chart')
    await page.context().close()
  })

  test('SOW: a work note after Confirm, then the record Activity (GIF)', async ({ browser }) => {
    rmSync(resolve(STATE, 'video'), { recursive: true, force: true })
    const page = await signedIn(browser, 'agent', { recordVideo: { dir: resolve(STATE, 'video'), size: { width: 1600, height: 900 } } })
    const incident = await createIncident('Email is down for the sales floor after the mail relay upgrade')
    const note = 'Mail relay restarted at 14:05; users on the sales floor can send again.'
    const t0 = Date.now()
    try {
      await scriptReply(page, actionMarkdown({ action: 'addWorkNote', text: note }, 'I will add a work note to this incident.'))
      const app = await sowTab(page, 'incident', incident)
      const start = (Date.now() - t0) / 1000
      await ask(app, 'Add a work note that the mail relay was restarted and users can send again.')
      await done(app, 60_000)
      await page.waitForTimeout(1200)
      await liveShot(page, 'servicenow-sow-writeback-confirm')
      await app.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()
      await expect(app.locator('.writeback-action-status').last()).toContainText(/Work note added/, { timeout: 30_000 })
      await expect.poll(() => journal(incident, 'work_notes'), { timeout: 30_000 }).toContain(note)
      await page.waitForTimeout(1500)
      // The Overview tab shows the record's Activity, with the agent's note on top.
      await page.getByRole('tab', { name: 'Overview' }).click()
      await expect(page.getByText(note).first()).toBeVisible({ timeout: 60_000 })
      await page.waitForTimeout(2500)
      writeFileSync(resolve(STATE, 'gif-marks.json'), JSON.stringify({ start, end: (Date.now() - t0) / 1000 }))
      await liveShot(page, 'servicenow-sow-writeback-applied')
    } finally {
      await page.context().close()
      await deleteRecord('incident', incident)
    }
    expect(readdirSync(resolve(STATE, 'video')).some((f) => f.endsWith('.webm'))).toBe(true)
  })

  test('Employee Center: the Ask Snowflake page', async ({ browser }) => {
    const page = await signedIn(browser, 'employee')
    await page.goto(`${instanceUrl()}/esc?id=sfagents_chat`, { waitUntil: 'domcontentloaded' })
    await chatIn(page, 'iframe.sfa-widget-frame')
    await liveShot(page, 'servicenow-portal')
    await page.context().close()
  })

  test('admin: action log and properties', async ({ browser }) => {
    test.skip(!process.env.SN_ADMIN_PASSWORD, 'SN_ADMIN_PASSWORD not set')
    const page = await signedIn(browser, 'admin')
    await page.goto(`${instanceUrl()}/${scope()}_action_log_list.do?sysparm_query=ORDERBYDESCsys_created_on`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('table.list2_table, table.data_list_table').first()).toBeVisible({ timeout: 60_000 })
    await liveShot(page, 'servicenow-action-log')
    await page.goto(`${instanceUrl()}/sys_properties_list.do?sysparm_query=${encodeURIComponent(`nameSTARTSWITH${scope()}.^ORDERBYname`)}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('table.list2_table, table.data_list_table').first()).toBeVisible({ timeout: 60_000 })
    await liveShot(page, 'servicenow-properties')
    await page.context().close()
  })
})

