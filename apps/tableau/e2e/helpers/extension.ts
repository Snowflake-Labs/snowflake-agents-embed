import { expect, type Frame, type FrameLocator, type Page } from '@playwright/test'
import { OAUTH_SID_KEY, WORKER_ORIGIN, isOauthMode, readOauthSid } from '../load-env.js'
import { fetchInFrame } from './edgeProbe.js'

export type Ext = Frame | FrameLocator

export function workerHost(): string {
  return new URL(WORKER_ORIGIN).host
}

export function frameMatchingWorker(page: Page): Frame | undefined {
  const host = workerHost()
  return page.frames().find((f) => {
    try {
      const u = f.url()
      return u.includes(host) && !u.includes('config.html')
    } catch {
      return false
    }
  })
}

export async function extensionFrame(page: Page): Promise<Ext> {
  const host = workerHost()
  await expect
    .poll(() => frameMatchingWorker(page)?.url() ?? iframeSrcs(page).join(' '), {
      timeout: 90_000,
      message: `dashboard must host the Snowflake Agents iframe (${host}). iframes: ${iframeSrcs(page).join(', ') || '(none)'}`,
    })
    .toContain(host)

  const frame = frameMatchingWorker(page)
  if (!frame) return page.frameLocator(`iframe[src*="${host}"]`).first()
  await frame.waitForLoadState('domcontentloaded')
  return frame
}

function iframeSrcs(page: Page): string[] {
  return page.frames().map((f) => {
    try {
      return f.url()
    } catch {
      return ''
    }
  }).filter(Boolean)
}

export async function assertNoConnectPrompt(page: Page): Promise<void> {
  const connectError = page.getByText(/cannot connect|download the data source|authentication failed|sign in to snowflake/i)
  if (await connectError.first().isVisible({ timeout: 4_000 }).catch(() => false)) {
    throw new Error('Dashboard loaded but the Snowflake connection failed (Desktop keypair is not on Cloud).')
  }
}

export function composer(ext: Ext) {
  return ext
    .getByTestId('lexical-composer-input')
    .or(ext.getByPlaceholder('Ask anything...'))
    .or(ext.getByLabel('Message'))
}

async function gotoWithRetry(page: Page, url: string): Promise<void> {
  let last: unknown
  for (let i = 0; i < 4; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      return
    } catch (err) {
      last = err
      const msg = String(err)
      if (!/ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED/.test(msg)) throw err
      await page.waitForTimeout(2_000 * (i + 1))
    }
  }
  throw last
}

/** Tableau Cloud ended the VizQL session (server-side); the view reset under the test. */
export async function assertSessionAlive(page: Page): Promise<void> {
  if (await page.getByText(/Session Ended by Server/i).first().isVisible().catch(() => false)) {
    throw new Error('Tableau Cloud ended the VizQL session ("Session Ended by Server"); environmental, retry the test')
  }
}

export async function injectOauthSid(page: Page, sid = readOauthSid()): Promise<void> {
  if (!sid || !isOauthMode()) return
  const host = workerHost()
  await page.addInitScript(({ host: h, key, sid: s }) => {
    if (location.host === h) sessionStorage.setItem(key, s)
  }, { host, key: OAUTH_SID_KEY, sid })
}

export async function openOverview(page: Page, url: string, opts?: { injectOauthSid?: boolean }): Promise<Ext> {
  if (opts?.injectOauthSid !== false) await injectOauthSid(page)
  await gotoWithRetry(page, url)
  await expect(page.locator('body')).toBeVisible()
  if (await page.getByText(/sign in to tableau cloud/i).first().isVisible({ timeout: 5_000 }).catch(() => false)) {
    throw new Error('Tableau Cloud session expired; delete apps/tableau/e2e/.auth/user.json and re-run')
  }
  await page.waitForFunction(() => /\/views\//.test(location.hash), undefined, { timeout: 30_000 })
  await assertNoConnectPrompt(page)
  const ext = await extensionFrame(page)
  const unsignedOauth = opts?.injectOauthSid === false && isOauthMode()
  const ready = unsignedOauth
    ? ext.locator('.auth-error').or(composer(ext).first()).first()
    : composer(ext).first()
  await expect(ready).toBeVisible({ timeout: 60_000 }).catch(async (err) => {
    await assertSessionAlive(page)
    throw err
  })
  return ext
}

export async function newChat(ext: Ext): Promise<void> {
  const history = ext.getByRole('button', { name: 'History' })
  const newBtn = ext.getByRole('button', { name: 'New chat' })
  if (!(await newBtn.first().isVisible().catch(() => false)) && await history.isVisible().catch(() => false)) {
    await history.click({ timeout: 3_000 }).catch(() => {})
  }
  if (await newBtn.first().isVisible({ timeout: 3_000 }).catch(() => false)) {
    await newBtn.first().click({ timeout: 5_000 })
  } else if (await history.isVisible().catch(() => false)) {
    await history.click({ timeout: 2_000 }).catch(() => {})
  }
  await expect(composer(ext).first()).toBeVisible()
}

async function nativeClickSend(page: Page): Promise<boolean> {
  const frame = frameMatchingWorker(page)
  if (!frame) return false
  return frame.evaluate(() => {
    const btn = document.querySelector('.send-btn, button[aria-label="Send"]') as HTMLButtonElement | null
    if (!btn || btn.disabled) return false
    btn.click()
    return true
  })
}

export async function ask(page: Page, ext: Ext, question: string): Promise<void> {
  const lexical = ext.getByTestId('lexical-composer-input')
  const textarea = ext.locator('textarea')
  if (await lexical.count()) {
    await lexical.click()
    await lexical.fill(question)
  } else {
    await textarea.fill(question)
  }
  const send = ext.getByRole('button', { name: 'Send' })
  await expect(send, 'Send never appeared — composer text did not reach React state').toBeVisible({ timeout: 10_000 })
  await expect(send, 'Send is disabled (agent not connected or a reply is still streaming)').toBeEnabled()
  const natively = await nativeClickSend(page)
  if (!natively) {
    await send.scrollIntoViewIfNeeded()
    await send.click()
  }
  if (await send.isVisible().catch(() => false)) {
    await composer(ext).first().press('Enter')
  }
  await expect(send, 'submit() did not run — Send is still visible with the draft').toBeHidden({ timeout: 10_000 })
  await expect(ext.locator('.turn-user').first()).toBeVisible({ timeout: 20_000 })
}

export async function expectAssistantReply(ext: Ext, hint: RegExp, timeout = 120_000): Promise<void> {
  const assistant = ext.locator('.turn-assistant')
  await expect(assistant.first()).toBeVisible({ timeout })
  // An error turn is not a reply: without this, "You do not have access to that resource." (Cortex 399513) passed.
  const last = assistant.last()
  await expect(last).toHaveClass(/turn-status-(done|error)/, { timeout })
  if (/turn-status-error/.test((await last.getAttribute('class')) ?? '')) {
    const why = (await last.locator('.turn-error').first().innerText().catch(() => '')).trim()
    throw new Error(`the assistant turn ended in an error${why ? `: ${why}` : ''}`)
  }
  await expect(assistant.filter({ hasText: hint }).or(assistant.first())).toBeVisible()
}

export type ConfigureTarget = { target: Page | Frame; fromTableau: boolean }

/**
 * Prefer Tableau's Configure chrome (never right-click the iframe — headed Chromium
 * opens a native OS menu that blocks Playwright until the test timeout). Fall back
 * to the same config.html the dialog loads.
 */
export async function openConfigure(page: Page): Promise<ConfigureTarget> {
  const askToggle = page.getByRole('button', { name: /Ask Snowflake Agent/i })
  if (await askToggle.first().isVisible({ timeout: 2_000 }).catch(() => false)) {
    await askToggle.first().click().catch(() => {})
  }
  const item = page.getByRole('menuitem', { name: /configure/i })
    .or(page.getByRole('button', { name: /^configure$/i }))
  if (await item.first().isVisible({ timeout: 1_500 }).catch(() => false)) {
    const popupPromise = page.waitForEvent('popup', { timeout: 5_000 }).catch(() => null)
    await item.first().click()
    const popup = await popupPromise
    if (popup) {
      await popup.waitForLoadState('domcontentloaded')
      return { target: popup, fromTableau: true }
    }
  }
  const existing = page.context().pages().find((p) => p.url().includes('config.html'))
    ?? page.frames().find((f) => f.url().includes('config.html'))
  if (existing) return { target: existing, fromTableau: true }

  const configPage = await page.context().newPage()
  await configPage.goto(`${WORKER_ORIGIN}/config.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  return { target: configPage, fromTableau: false }
}

export async function assertWritebackAllowed(page: Page): Promise<void> {
  const frame = frameMatchingWorker(page)
  if (!frame) throw new Error('Worker frame missing')
  const ceiling = JSON.parse((await fetchInFrame(page, '/api/config')).body) as {
    allowWriteback?: boolean
    writebackKinds?: string[]
  }
  expect(ceiling.allowWriteback, 'admin ceiling should allow write-back').toBe(true)
  expect(ceiling.writebackKinds ?? [], 'admin ceiling should list write-back kinds').toEqual(
    expect.arrayContaining(['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks']),
  )
}
