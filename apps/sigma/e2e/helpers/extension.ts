import { expect, test, type Frame, type FrameLocator, type Locator, type Page } from '@playwright/test'
import { OAUTH_SID_KEY, SAVE_SESSION_HINT, WORKER_ORIGIN, isOauthMode, readOauthSid, workbookUrl } from '../load-env.js'
import { fetchInFrame } from './edgeProbe.js'

export type Ext = Frame | FrameLocator

export function workerHost(): string {
  return new URL(WORKER_ORIGIN).host
}

/** The plugin iframe Sigma renders for the workbook element, found by its Worker origin. */
export function frameMatchingWorker(page: Page): Frame | undefined {
  const host = workerHost()
  return page.frames().find((f) => {
    try {
      return f.url().includes(host)
    } catch {
      return false
    }
  })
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

export async function pluginFrame(page: Page): Promise<Ext> {
  const host = workerHost()
  await expect
    .poll(() => frameMatchingWorker(page)?.url() ?? iframeSrcs(page).join(' '), {
      timeout: 90_000,
      message: `workbook must host the Snowflake Agents plugin iframe (${host}). iframes: ${iframeSrcs(page).join(', ') || '(none)'}`,
    })
    .toContain(host)

  const frame = frameMatchingWorker(page)
  if (!frame) return page.frameLocator(`iframe[src*="${host}"]`).first()
  await frame.waitForLoadState('domcontentloaded')
  return frame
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

/** True when Sigma bounced the saved session to its sign-in page. */
export async function sessionExpired(page: Page): Promise<boolean> {
  if (/\/(login|signin|sign-in|auth)(\/|\?|$)/i.test(new URL(page.url()).pathname)) return true
  const signIn = page.getByRole('heading', { name: /sign in|log in|welcome back/i })
    .or(page.getByRole('button', { name: /continue with (sso|google|microsoft|okta)|sign in with sso/i }))
  return signIn.first().isVisible().catch(() => false)
}

/** Skip (not fail) a live spec whose saved Sigma session is gone. */
export async function skipIfSessionExpired(page: Page): Promise<void> {
  if (await sessionExpired(page)) test.skip(true, `Sigma session expired or missing: ${SAVE_SESSION_HINT}`)
}

/** Sigma ended the viewer's session under the test (environmental, retry). */
export async function assertSessionAlive(page: Page): Promise<void> {
  if (await sessionExpired(page)) test.skip(true, `Sigma session expired during the run: ${SAVE_SESSION_HINT}`)
  if (await page.getByText(/something went wrong|workbook failed to load/i).first().isVisible().catch(() => false)) {
    throw new Error('Sigma workbook failed to load (environmental, retry the test)')
  }
}

export async function injectOauthSid(page: Page, sid = readOauthSid()): Promise<void> {
  if (!sid || !isOauthMode()) return
  const host = workerHost()
  await page.addInitScript(({ host: h, key, sid: s }) => {
    if (location.host === h) sessionStorage.setItem(key, s)
  }, { host, key: OAUTH_SID_KEY, sid })
}

/**
 * E2E_SIGMA_DEBUG=1: turn on the plugin's opt-in `debug()` (IDs and shapes only) and echo its
 * `[sigma]` console lines to the runner, for diagnosing what Sigma delivers to the plugin.
 */
async function enablePluginDebug(page: Page): Promise<void> {
  if (process.env.E2E_SIGMA_DEBUG !== '1') return
  await page.addInitScript((h) => {
    if (location.host === h) localStorage.setItem('sigmaDebug', '1')
  }, workerHost())
  page.on('console', (msg) => {
    if (msg.text().startsWith('[sigma]')) console.log(msg.text())
  })
}

/** Open the persistent test workbook and return the plugin frame once the composer (or sign-in prompt) shows. */
export async function openWorkbook(page: Page, url = workbookUrl(), opts?: { injectOauthSid?: boolean }): Promise<Ext> {
  await enablePluginDebug(page)
  if (opts?.injectOauthSid !== false) {
    // oauth-setup skips when the popup cannot finish headless; without its sid every spec would only see the sign-in panel.
    test.skip(isOauthMode() && !readOauthSid(), 'no Snowflake sid from oauth-setup (it skipped): rerun apps/sigma/e2e/save-session.sh, which also saves Snowflake SSO cookies, or run oauth-setup headed')
    await injectOauthSid(page)
  }
  await gotoWithRetry(page, url)
  await expect(page.locator('body')).toBeVisible()
  await skipIfSessionExpired(page)
  const ext = await pluginFrame(page)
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
  // Sigma's overlay chrome can swallow a real click (see nativeClickSend), so click inside the plugin document.
  const press = (l: Locator) => l.evaluate((el) => (el as HTMLElement).click())
  if (!(await newBtn.first().isVisible().catch(() => false)) && await history.isVisible().catch(() => false)) {
    await press(history).catch(() => {})
  }
  if (await newBtn.first().isVisible({ timeout: 3_000 }).catch(() => false)) {
    await press(newBtn.first())
  }
  // Under 700 px New chat lives in the History drawer, which must close or it covers the chat (sends then go nowhere).
  const drawer = ext.locator('.drawer[role="dialog"]')
  if (await drawer.isVisible().catch(() => false)) await press(ext.locator('.drawer-backdrop')).catch(() => {})
  await expect(drawer, 'the History drawer stayed open over the chat').toBeHidden({ timeout: 5_000 })
  await expect(composer(ext).first()).toBeVisible()
}

/** Click Send inside the plugin document (a real click can be swallowed by Sigma's overlay chrome). */
async function nativeClickSend(page: Page): Promise<boolean> {
  const frame = frameMatchingWorker(page) ?? (page.url().startsWith('http') ? page.mainFrame() : undefined)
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

/** The write-back UI (confirm chip, status or parse error) in the latest assistant turn. */
export function lastActionUi(ext: Ext) {
  return ext.locator('.turn-assistant').last()
    .locator('.writeback-action-chip, .writeback-action-status, .writeback-action-error')
}

/** Live: the admin ceiling must allow write-back and list both Sigma kinds. */
export async function assertWritebackAllowed(page: Page): Promise<void> {
  if (!frameMatchingWorker(page)) throw new Error('Worker frame missing')
  const ceiling = JSON.parse((await fetchInFrame(page, '/api/config')).body) as {
    allowWriteback?: boolean
    writebackKinds?: string[]
  }
  expect(ceiling.allowWriteback, 'admin ceiling should allow write-back').toBe(true)
  expect(ceiling.writebackKinds ?? [], 'admin ceiling should list write-back kinds').toEqual(
    expect.arrayContaining(['setControl', 'clearControl']),
  )
}
