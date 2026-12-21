import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { salesforceLightningHost } from '../../../e2e/shared/hosts/salesforce.js'
import { HARNESS_JWT, harnessAsk, installHarness, gotoHarness, harnessComposer, type HarnessOptions } from './harness/harness.js'
import { actionMarkdown, sseBody } from './harness/sse.js'
import { SF_AUTH_FILE, lightningUrl } from './load-env.js'

// Regenerates docs/salesforce/images/*. Run notes: apps/salesforce/e2e/README.md "Docs capture". Review every image before committing.
const OUT = resolve(process.cwd(), 'docs/salesforce/images')
const STATE = resolve(process.cwd(), 'apps/salesforce/e2e/.state')
mkdirSync(OUT, { recursive: true })
mkdirSync(STATE, { recursive: true })
const shot = (name: string) => resolve(OUT, `${name}.png`)

async function open(page: Page, opts: HarnessOptions): Promise<FrameLocator> {
  const h = await installHarness(page, { jwt: HARNESS_JWT, ...opts })
  await gotoHarness(page)
  return h.app
}

const errorShot = async (page: Page, name: string) => {
  await page.screenshot({ path: shot(name), clip: { x: 0, y: 0, width: 520, height: 420 } })
}

test.describe('error states @errors', () => {
  test('sign-in failure (session 401)', async ({ page }) => {
    const app = await open(page, { sessionStatus: 401 })
    await expect(app.getByText(/Snowflake did not accept your Salesforce sign-in/)).toBeVisible({ timeout: 20_000 })
    await errorShot(page, 'salesforce-error-sign-in')
  })

  test('session expired (agent run 403)', async ({ page }) => {
    const app = await open(page, { reply: () => ({ status: 403, body: JSON.stringify({ error: 'forbidden' }) }) })
    await expect(harnessComposer(app)).toBeVisible({ timeout: 20_000 })
    await harnessAsk(app, 'How are sales trending?')
    await expect(app.getByText(/Your session has expired/)).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(1500)
    await errorShot(page, 'salesforce-error-session-expired')
  })

  test('write-back denied', async ({ page }) => {
    const app = await open(page, {
      reply: actionMarkdown({ action: 'updateField', field: 'Industry', value: 'Technology' }, 'I set the industry.'),
      ceiling: { allowWriteback: true, writebackKinds: ['navigateToRecord'] },
    })
    await expect(harnessComposer(app)).toBeVisible({ timeout: 20_000 })
    await harnessAsk(app, 'Set the rating to Hot')
    await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 20_000 })
    await expect(app.getByText(/not allowed/i).first()).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1000)
    await errorShot(page, 'salesforce-error-writeback-denied')
  })
})

const HIDE_IDENTITY = `
  .slds-global-header__item_user, .branding-userProfile-button, .profileTrigger, button.userProfile-button,
  .oneUserProfileCardTrigger, [data-aura-class*="userProfile"], .slds-global-header__item--user { visibility: hidden !important; }
  a[href*="/lightning/r/User/"], .uiOutputEmail, [data-output-element-id*="Username"] { visibility: hidden !important; }
`

async function clipShot(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) {
  await page.addStyleTag({ content: HIDE_IDENTITY })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: shot(name), clip: clip ?? { x: 0, y: 96, width: 1600, height: 804 } })
}

const origin = () => new URL(lightningUrl()).origin
const accountId = () => /\/Account\/([A-Za-z0-9]{15,18})/.exec(lightningUrl())?.[1] ?? ''

type Scope = Pick<Page, 'locator' | 'getByRole' | 'getByTestId' | 'getByPlaceholder' | 'getByLabel'>
async function ask(app: Scope, text: string) {
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).or(app.getByLabel('Message')).first()
  await box.click()
  await box.fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
}

test.describe('live org @live', () => {
  test.skip(!existsSync(SF_AUTH_FILE), 'no saved Salesforce session')

  test('account page and answer', async ({ page }) => {
    const app = await salesforceLightningHost(process.env.E2E_AUTH_MODE ?? 'worker').open(page)
    await app.locator('.empty-state-greeting-line').evaluate((el) => { el.textContent = 'Good afternoon' }).catch(() => {})
    await clipShot(page, 'salesforce-account-page')
    await ask(app, 'Show total sales by category as a bar chart.')
    await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 180_000 })
    await expect(app.locator('.chart-artifact svg, .chart-artifact canvas').first()).toBeVisible({ timeout: 30_000 })
    await clipShot(page, 'salesforce-chat-answer')
  })

  test('write-back', async ({ browser }) => {
    const edge = process.env.SALESFORCE_EDGE_URL ?? ''
    const org = process.env.SF_ORG_ALIAS?.trim() ?? ''
    test.skip(!edge || !accountId() || !org, 'needs SALESFORCE_EDGE_URL, SF_ORG_ALIAS and an Account URL')
    const id = accountId()
    const get = () => JSON.parse(((s) => s.slice(s.indexOf('{')))(execFileSync('sf', ['data', 'get', 'record', '-o', org, '-s', 'Account', '-i', id, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } }))).result.Industry ?? ''
    const original: string = get()
    const next = original === 'Technology' ? 'Energy' : 'Technology'
    const ctx = await browser.newContext({ storageState: SF_AUTH_FILE, viewport: { width: 1600, height: 900 }, recordVideo: { dir: resolve(STATE, 'video'), size: { width: 1600, height: 900 } } })
    const page = await ctx.newPage()
    const t0 = Date.now()
    try {
      await page.route(`${edge}/api/agent/run`, (r) =>
        r.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody(actionMarkdown({ action: 'updateField', field: 'Industry', value: next }, `Setting the account industry to ${next}.`)) }))
      const app = await salesforceLightningHost(process.env.E2E_AUTH_MODE ?? 'worker').open(page)
      const start = (Date.now() - t0) / 1000
      await ask(app, `Set this account's industry to ${next}.`)
      await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 60_000 })
      await page.waitForTimeout(1500)
      await app.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()
      await expect.poll(get, { timeout: 30_000 }).toBe(next)
      await page.waitForTimeout(3000)
      await clipShot(page, 'salesforce-writeback-applied')
      writeFileSync(resolve(STATE, 'gif-marks.json'), JSON.stringify({ start, end: (Date.now() - t0) / 1000 }))
    } finally {
      execFileSync('sf', ['data', 'update', 'record', '-o', org, '-s', 'Account', '-i', id, '-v', `Industry='${original}'`], { stdio: 'ignore' })
      await ctx.close()
    }
    const vids = readdirSync(resolve(STATE, 'video')).filter((f) => f.endsWith('.webm'))
    expect(vids.length).toBeGreaterThan(0)
  })

  test('setup pages', async ({ page }) => {
    await page.goto(origin() + '/lightning/setup/SecurityCspTrustedSite/home', { waitUntil: 'domcontentloaded' })
    const list = page.frameLocator('iframe').locator('table.list').first()
    await expect(list).toBeVisible({ timeout: 60_000 })
    // Hide the Created By / Last Modified By columns (user names) and the unrelated stock row.
    for (const f of page.frames()) {
      await f.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('table.list tr'))
        const head = rows.find((r) => r.querySelector('th'))
        if (!head) return
        const hide = Array.from(head.children).map((c, i) => (/Created By|Last Modified By/.test(c.textContent ?? '') ? i : -1)).filter((i) => i >= 0)
        for (const r of rows) for (const i of hide) (r.children[i] as HTMLElement | undefined)?.style.setProperty('visibility', 'hidden')
        for (const r of rows) if (/TrailheadHeroku/.test(r.textContent ?? '')) (r as HTMLElement).style.setProperty('display', 'none')
      }).catch(() => {})
    }
    await clipShot(page, 'salesforce-setup-csp')
  })
})
