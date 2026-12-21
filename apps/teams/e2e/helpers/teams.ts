import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Frame, Locator, Page } from '@playwright/test'
import * as OTPAuth from 'otpauth'

export const TEAMS_URL = 'https://teams.cloud.microsoft'
const KEYCHAIN_SERVICE = 'snowflake-agents-embed-teams-totp'

/** Env, then the macOS Keychain item, then a 0600 file. Never logs the value. */
export function totpSecret(): string {
  const fromEnv = process.env.TEAMS_TOTP_SECRET?.trim()
  if (fromEnv) return fromEnv
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (out) return out
    } catch {
      /* not in the keychain */
    }
  }
  const file = join(homedir(), '.config', 'snowflake-agents-embed', 'teams-totp-secret')
  try {
    if (statSync(file).mode & 0o077) throw new Error(`${file} must be chmod 600`)
    const v = readFileSync(file, 'utf8').trim()
    if (v) return v
  } catch (e) {
    if ((e as Error).message.includes('chmod')) throw e
  }
  throw new Error('No Teams TOTP seed: set TEAMS_TOTP_SECRET, add the Keychain item, or create the 0600 file')
}

export function totpCode(secret: string): string {
  return new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret.replace(/\s+/g, '').toUpperCase()),
  }).generate()
}

export function teamsCredentials(): { user: string; password: string } {
  const user = process.env.TEAMS_USERNAME
  const password = process.env.TEAMS_PASSWORD
  if (!user || !password) throw new Error('TEAMS_USERNAME and TEAMS_PASSWORD are required')
  return { user, password }
}

export async function visible(l: Locator, timeout: number): Promise<boolean> {
  try {
    await l.waitFor({ state: 'visible', timeout })
    return true
  } catch {
    return false
  }
}

export async function preferWebApp(page: Page): Promise<void> {
  const b = page.getByRole('button', { name: /use the web app instead/i })
  if (await visible(b, 8_000)) {
    await b.click()
    await page.waitForTimeout(3_000)
  }
}

const LOGIN_HOST = 'login.microsoftonline.com'

/** Answers Entra's second factor with a TOTP code instead of an Authenticator push (no person needed). */
export async function answerMfa(at: Page | Frame, secret: string = totpSecret()): Promise<void> {
  const another = at.getByText(/can.?t use my microsoft authenticator app right now/i).first()
  if (await visible(another, 15_000)) await another.click()
  const option = at.getByText('Use a verification code', { exact: true }).first()
  if (await visible(option, 15_000)) await option.click()
  const code = at.getByRole('textbox').first()
  await code.waitFor({ timeout: 45_000 })
  await code.fill(totpCode(secret))
  await at.getByRole('button', { name: /verify|sign in|next|submit/i }).click()
  const stay = at.getByRole('button', { name: /^no$/i })
  if (await visible(stay, 5_000)) await stay.click()
}

// A saved session can be sent back through MFA (after a session revoke), on the page or in an auth frame.
async function stepUpIfAsked(page: Page): Promise<boolean> {
  for (const at of [page.mainFrame(), ...page.frames()]) {
    if (!at.url().includes(LOGIN_HOST)) continue
    const mfa = at.getByText(/approve sign in request|can.?t use my microsoft authenticator|use a verification code|enter code/i).first()
    if (!(await visible(mfa, 3_000))) continue
    await answerMfa(at)
    return true
  }
  return false
}

const APP_NAME = /Snowflake Agent/i

/** Opens the sideloaded personal tab and returns the frame that hosts the edge. */
export async function openTab(page: Page, appId: string, host: string): Promise<Frame> {
  await page.goto(TEAMS_URL, { waitUntil: 'domcontentloaded' })
  await preferWebApp(page)
  await page.goto(`${TEAMS_URL}/_#/apps/${appId}/sections/agents-tab`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  await preferWebApp(page)
  const inHost = () => page.frames().find((f) => f.url().includes(host))
  await page.waitForTimeout(6_000)
  if (await stepUpIfAsked(page)) await page.waitForTimeout(6_000)
  if (!inHost()) {
    const rail = page.getByRole('button', { name: APP_NAME }).first()
    if (await visible(rail, 10_000)) await rail.click()
  }
  let deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const f = inHost()
    if (f) return f
    if (await stepUpIfAsked(page)) deadline = Date.now() + 60_000
    await page.waitForTimeout(2_000)
  }
  throw new Error(`the tab iframe for ${host} did not load`)
}

export function composer(frame: Frame): Locator {
  return frame.locator('[data-testid="lexical-composer-input"], .lexical-composer-input, [contenteditable="true"]').first()
}
