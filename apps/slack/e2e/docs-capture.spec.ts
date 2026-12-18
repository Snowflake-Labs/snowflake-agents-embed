/**
 * Regenerates docs/slack/images/*. Run notes: apps/slack/e2e/README.md "Docs capture". Review every image
 * for workspace names, user names and IDs before committing.
 *   @errors  credential-free: the real Node edge and SPA build, /api/* mocked in the browser.
 *   @live    the dev workspace in app.slack.com (saved session) and the deployed edge. Ask before running.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mintRedeemCode } from '../../../packages/slack-edge/src/session.ts'
import { page as edgePage } from '../../../packages/slack-edge/src/pages.ts'
import { slackSpaHost } from '../../../e2e/shared/hosts/slack.js'
import { ChatPage } from '../../../e2e/shared/chat.js'
import { startEdge, startUpstream, STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET, STUB_SIGNING_SECRET, TEAM } from './edge-local/stack.js'
import { composer, messages, openConversation, reply, send, slash } from './helpers/slack-web.js'
import { mockSpaApi, sseError } from './helpers/spa-mock.js'
import { SLACK_AUTH_FILE } from './load-env.js'

const OUT = resolve(process.cwd(), 'docs/slack/images')
const STATE = resolve(process.cwd(), 'apps/slack/e2e/.state')
const DIST = resolve(process.cwd(), 'packages/slack/dist')
mkdirSync(OUT, { recursive: true })
mkdirSync(STATE, { recursive: true })
const shot = (name: string) => resolve(OUT, `${name}.png`)

test.describe('error states @errors', () => {
  test.beforeAll(() => {
    const build = 'run `npm run build -w packages/slack` first'
    if (!existsSync(resolve(DIST, 'index.html'))) throw new Error(`packages/slack/dist is missing; ${build}`)
    // A build from before /#code= sign-in never redeems, and every shot would show the sign-in error.
    const assets = readdirSync(resolve(DIST, 'assets')).filter((f) => f.endsWith('.js'))
    if (!assets.some((f) => readFileSync(resolve(DIST, 'assets', f), 'utf8').includes('/session/redeem'))) throw new Error(`packages/slack/dist is stale; ${build}`)
  })

  async function openMockedSpa(page: Page, run: () => string) {
    const up = await startUpstream()
    const edge = await startEdge({
      SLACK_AUTH_MODE: 'pat', SPCS_BASE: up.base, SPCS_PAT: STUB_PAT, EDGE_SESSION_SECRET: STUB_EDGE_SECRET,
      SLACK_SHARED_SECRET: STUB_SHARED_SECRET, SLACK_SIGNING_SECRET: STUB_SIGNING_SECRET, SLACK_TEAM_ID: TEAM, SLACK_DIST_ROOT: DIST,
    })
    await mockSpaApi(page, edge.origin, { run })
    const code = await mintRedeemCode({ t: TEAM, u: 'U0DOCS', n: 'Docs User', a: Math.floor(Date.now() / 1000) }, STUB_EDGE_SECRET)
    await page.goto(`${edge.origin}/#code=${encodeURIComponent(code)}`)
    const box = page.getByTestId('lexical-composer-input').or(page.getByPlaceholder('Ask anything...')).first()
    await expect(box).toBeVisible({ timeout: 30_000 })
    await box.click()
    await box.fill('What are total sales by region?')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    return { stop: async () => { await edge.stop(); await up.close() } }
  }

  const cases = [
    { name: 'slack-error-agent-forbidden', code: 'agent_forbidden', message: 'Insufficient privileges to operate on agent.', text: /do not have access to that resource/i },
    { name: 'slack-error-network-policy', code: 'network_policy_blocked', message: 'Network policy is required.', text: /network policy is blocking/i },
  ]
  for (const c of cases) {
    test(c.name, async ({ page }) => {
      const s = await openMockedSpa(page, () => sseError(c.code, c.message))
      try {
        await expect(page.getByText(c.text).first()).toBeVisible({ timeout: 30_000 })
        await page.waitForTimeout(800)
        await page.screenshot({ path: shot(c.name) })
      } finally { await s.stop() }
    })
  }

  // The edge's own completion page, rendered from its template (no OAuth round trip).
  test('slack-link-complete', async ({ page }) => {
    const res = edgePage('Linked', 'Your Slack account is now linked to Snowflake. Return to Slack.')
    await page.setContent(await res.text())
    await page.screenshot({ path: shot('slack-link-complete'), clip: { x: 200, y: 40, width: 600, height: 140 } })
  })
})

// Hide the workspace switcher, top bar and sidebar, and every human name and avatar; keep the app's own.
const MASK = `
  .p-control_strip, .p-top_nav, .p-ia4_client__sidebar, .p-client_workspace__sidebar, [data-qa="channel_sidebar"],
  [data-qa="team-menu-trigger"], .p-ia4_top_nav, .p-tab_rail { visibility: hidden !important; }
`
/** Rename human senders and mentions, hide their avatars, and blank Slack IDs in message text. Idempotent. */
function maskDom(bot: string) {
  const id = /\b([CDGUW])0[A-Z0-9]{8,}\b/g
  for (const row of document.querySelectorAll<HTMLElement>('[data-qa="message_container"]')) {
    const mine = !!row.querySelector('[data-qa="message_sender_name"]')?.textContent?.includes(bot)
    for (const el of row.querySelectorAll<HTMLElement>('[data-qa="message_sender_name"]')) if (!mine && el.textContent !== 'Test User') el.textContent = 'Test User'
    for (const el of row.querySelectorAll<HTMLElement>('[data-qa="message_sender_avatar"], .c-message_kit__avatar')) if (!mine) el.style.visibility = 'hidden'
    for (const el of row.querySelectorAll<HTMLElement>('.c-member_slug:not([data-channel-id]), [data-member-id]')) if (!el.textContent?.includes(bot) && el.textContent !== '@Test User') el.textContent = '@Test User'
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue && id.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(id, '$1XXXXXXXXXX')
  }
}
async function maskPeople(page: Page, botName: string) {
  await page.addStyleTag({ content: MASK })
  await page.evaluate(maskDom, botName)
}
/** Keep the mask applied while a video records (installs before any page script). */
const liveMask = (botName: string) => `(() => { const go = () => (${String(maskDom)})(${JSON.stringify(botName)})
    const style = () => { if (document.head && !document.getElementById('docs-mask')) { const s = document.createElement('style'); s.id = 'docs-mask'; s.textContent = ${JSON.stringify(MASK)}; document.head.append(s) } }
    new MutationObserver(() => { style(); go() }).observe(document, { subtree: true, childList: true, characterData: true }) })()`

/** Clip to the conversation pane (or the full window if Slack renamed it). */
async function paneShot(page: Page, name: string, botName: string) {
  await maskPeople(page, botName)
  await page.mouse.move(5, 5)
  await page.waitForTimeout(1200)
  const pane = page.locator('.p-view_contents--primary, [data-qa="message_pane"]').first()
  const box = await pane.boundingBox().catch(() => null)
  await page.screenshot({ path: shot(name), ...(box ? { clip: box } : {}) })
}

/** Clip to the last `n` messages, so older history and the conversation header (a DM's name) stay out. */
async function lastShot(page: Page, name: string, botName: string, n: number) {
  await maskPeople(page, botName)
  await page.mouse.move(5, 5)
  await page.waitForTimeout(1200)
  const all = messages(page)
  const count = await all.count()
  const boxes = []
  for (let i = Math.max(0, count - n); i < count; i++) boxes.push(await all.nth(i).boundingBox())
  const b = boxes.filter((x) => x !== null)
  if (!b.length) throw new Error(`${name}: no messages to clip`)
  // Rows can be shorter than their text (Slack groups a sender's messages), so pad the top generously.
  const pane = await page.locator('.p-view_contents--primary, [data-qa="message_pane"]').first().boundingBox().catch(() => null)
  const x = pane?.x ?? Math.min(...b.map((r) => r.x))
  const right = pane ? pane.x + pane.width : Math.max(...b.map((r) => r.x + r.width))
  const y = Math.max(0, Math.min(...b.map((r) => r.y)) - 32)
  const bottom = Math.max(...b.map((r) => r.y + r.height)) + 12
  await page.screenshot({ path: shot(name), clip: { x, y, width: right - x, height: bottom - y } })
}

async function settled(row: Locator, timeout = 180_000) {
  let last = ''
  let stable = 0
  const end = Date.now() + timeout
  while (Date.now() < end && stable < 3) {
    await row.page().waitForTimeout(2000)
    const now = await row.innerText().catch(() => '')
    stable = now === last && now.length > 20 && !/thinking/i.test(now) ? stable + 1 : 0
    last = now
  }
}

async function newChat(page: Page) {
  await page.locator('[data-qa="ai_app_new_chat"]').or(page.getByRole('button', { name: /new chat/i })).first().click()
  await expect(composer(page)).toBeVisible({ timeout: 30_000 })
}

/** Wait for `done`, then for the "is working" status to clear and the text to stop changing. */
async function answered(page: Page, done: Locator, timeout = 240_000) {
  await expect(done.last()).toBeVisible({ timeout })
  await expect(page.getByText(/is working/i)).toHaveCount(0, { timeout })
  await settled(messages(page).last(), 30_000)
}

test.describe('dev workspace @live', () => {
  const team = process.env.SLACK_TEAM_ID ?? ''
  const dm = process.env.SLACK_E2E_DM_ID ?? ''
  const channel = process.env.SLACK_E2E_CHANNEL_ID ?? ''
  const bot = process.env.SLACK_E2E_BOT_NAME ?? 'Snowflake Agents'
  // Slack rejects slash commands in threads, and an assistant-view app's DM tab is one.
  const slashAt = process.env.SLACK_E2E_SLASH_ID || dm
  const openChat = async (page: Page) => {
    await openConversation(page, team, dm)
    // Apps with the assistant view label the DM tab "Chat"; others "Messages".
    const tab = page.getByRole('tablist', { name: new RegExp(`^${bot} views$`, 'i') }).getByRole('tab', { name: /^(messages|chat)$/i })
    if (await tab.isVisible().catch(() => false)) await tab.click()
    await expect(composer(page)).toBeVisible({ timeout: 30_000 })
  }
  test.beforeEach(() => {
    test.skip(!existsSync(SLACK_AUTH_FILE), 'no Slack session; run the setup project first')
    test.skip(!team || !dm, 'SLACK_TEAM_ID and SLACK_E2E_DM_ID must be set')
  })

  test('home, answer, chart and agent picker', async ({ page }) => {
    test.setTimeout(600_000)
    await openConversation(page, team, dm)
    // The conversation's App Home tab, not the workspace rail's Home.
    await page.locator('[data-qa="app_home"]').click()
    await expect(page.getByText(/which agent should answer|sign out of snowflake|sign in to snowflake/i).first()).toBeVisible({ timeout: 60_000 })
    await paneShot(page, 'slack-home', bot)

    // Each question in a fresh assistant thread, so older history stays out of the shot. Slack virtualizes
    // the message list, so wait on the answer's own content (an amount, the chart image), not row counts.
    await openChat(page)
    await newChat(page)
    await send(page, 'What are total sales and profit by region?')
    await answered(page, page.locator('[data-qa="message_container"]').filter({ hasText: /[£$€]\s?\d/ }))
    await paneShot(page, 'slack-dm-answer', bot)

    await newChat(page)
    await send(page, 'Chart monthly sales for the last 12 months as a line chart')
    const chart = page.locator('[data-qa="message_container"]').getByRole('img', { name: /sales/i }).last()
    await answered(page, chart)
    // The chart renders below the result table; bring it to the bottom of the pane.
    await chart.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await paneShot(page, 'slack-chart', bot)

    await openConversation(page, team, slashAt)
    const before = await messages(page).count()
    await slash(page, '/snowflake agents')
    await reply(page, /which agent should answer/i, before, 60_000)
    // The self-DM header and intro show the user's name, so clip to the picker message.
    await lastShot(page, 'slack-agent-picker', bot, 1)
  })

  test('assistant pane', async ({ page }) => {
    test.skip(process.env.SLACK_E2E_ASSISTANT !== '1', 'set SLACK_E2E_ASSISTANT=1 when the app has the assistant view')
    await openConversation(page, team, dm)
    await page.locator('[data-qa="ai_app_new_chat"]').or(page.getByRole('button', { name: /new chat/i })).first().click()
    await page.waitForTimeout(4000)
    await paneShot(page, 'slack-assistant-pane', bot)
  })

  // In the DM, where any user can turn write-back on from Home (channels need a workspace admin). The denial is a
  // real guard: SLACK_E2E_CHANNEL_ID is not on SLACK_WRITEBACK_CHANNELS, so a post there is refused.
  test('write-back applied and denied', async ({ browser }) => {
    test.skip(!channel, 'SLACK_E2E_CHANNEL_ID is not set')
    test.skip(process.env.SLACK_ALLOW_WRITEBACK !== '1', 'write-back is off for this deployment')
    test.setTimeout(600_000)
    const size = { width: 1600, height: 900 }
    const context = await browser.newContext({ storageState: SLACK_AUTH_FILE, viewport: size, recordVideo: { dir: resolve(STATE, 'video'), size } })
    await context.addInitScript(liveMask(bot))
    const page = await context.newPage()
    const t0 = Date.now()
    const marks: Record<string, number | string> = {}
    const mark = (k: string) => { marks[k] = (Date.now() - t0) / 1000 }
    const dmWriteback = async (on: boolean) => {
      await openConversation(page, team, dm)
      await page.locator('[data-qa="app_home"]').click()
      const state = page.getByText(/write-back in dms is (on|off)/i).first()
      await expect(state).toBeVisible({ timeout: 60_000 })
      if (/ is on/i.test(await state.innerText()) !== on) await page.getByRole('button', { name: on ? /^turn on$/i : /^turn off$/i }).click()
      await expect(page.getByText(on ? /write-back in dms is on/i : /write-back in dms is off/i).first()).toBeVisible({ timeout: 30_000 })
    }
    try {
      await dmWriteback(true)
      await openChat(page)
      await newChat(page)
      mark('gifStart')
      await send(page, 'Post a one-line summary of the top product category by sales here')
      await answered(page, page.locator('[data-qa="message_container"]').filter({ hasText: /posted the message/i }))
      mark('gifEnd')
      // The sidebar shows the workspace and people, so the GIF is cropped to the pane (ffmpeg crop W:H:X:Y).
      const box = await page.locator('.p-view_contents--primary, [data-qa="message_pane"]').first().boundingBox()
      if (box) marks.crop = [box.width, box.height, box.x, box.y].map((n) => Math.floor(n / 2) * 2).join(':')
      await paneShot(page, 'slack-writeback-applied', bot)

      await newChat(page)
      await send(page, `Post a one-line summary of the top product category by sales to channel ${channel}`)
      await answered(page, page.locator('[data-qa="message_container"]').filter({ hasText: /not applied \(postMessage\)/i }))
      await paneShot(page, 'slack-error-writeback-denied', bot)
    } finally {
      await dmWriteback(false).catch(() => {})
      writeFileSync(resolve(STATE, 'gif-marks.json'), JSON.stringify(marks))
      await page.close()
      await page.video()?.saveAs(resolve(STATE, 'live.webm'))
      await context.close()
    }
  })

  test('web chat (SPA)', async ({ page }) => {
    test.skip(!process.env.EDGE_PUBLIC_URL, 'EDGE_PUBLIC_URL is not set')
    test.setTimeout(300_000)
    const chat = new ChatPage(page, await slackSpaHost('docs').open(page))
    await chat.newChat()
    await chat.askAndWait('What are total sales by region?')
    await page.waitForTimeout(2000)
    await page.screenshot({ path: shot('slack-spa-chat') })
  })

  // Signs the test user out, so it runs only on request and last. Re-link afterwards (DM the app, Sign in).
  test('sign-in prompt and not-linked', async ({ page }) => {
    test.skip(process.env.SLACK_CAPTURE_SIGNOUT !== '1', 'set SLACK_CAPTURE_SIGNOUT=1 (signs the test user out)')
    await openConversation(page, team, slashAt)
    let before = await messages(page).count()
    await slash(page, '/snowflake signout')
    await reply(page, /signed out of snowflake/i, before, 60_000)
    await openChat(page)
    before = await messages(page).count()
    await send(page, 'What are total sales by region?')
    await reply(page, /sign in to snowflake/i, before + 1, 90_000)
    await lastShot(page, 'slack-signin', bot, 2)
    await openConversation(page, team, slashAt)
    before = await messages(page).count()
    await slash(page, '/snowflake agents')
    await reply(page, /sign in to snowflake/i, before, 60_000)
    await lastShot(page, 'slack-error-not-linked', bot, 1)
  })
})
