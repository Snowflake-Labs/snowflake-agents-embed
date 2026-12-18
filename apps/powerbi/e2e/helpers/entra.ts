import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import * as OTPAuth from 'otpauth'

export const PBI_URL = 'https://app.powerbi.com'

/** Env, then the Tableau e2e Keychain item (same Entra test user), then a 0600 file. Never logs the value. */
export function entraTotpSecret(): string {
  const fromEnv = process.env.ENTRA_TEST_TOTP_SECRET?.trim()
  if (fromEnv) return fromEnv
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('security', ['find-generic-password', '-s', 'snowflake-agents-embed-tableau-entra-totp', '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (out) return out
    } catch {
      /* not in the keychain */
    }
  }
  const file = join(homedir(), '.config', 'snowflake-agents-embed', 'tableau-entra-totp-secret')
  try {
    if (statSync(file).mode & 0o077) throw new Error(`${file} must be chmod 600`)
    const v = readFileSync(file, 'utf8').trim()
    if (v) return v
  } catch (e) {
    if ((e as Error).message.includes('chmod')) throw e
  }
  throw new Error('No Entra TOTP seed: set ENTRA_TEST_TOTP_SECRET, add the Keychain item, or create the 0600 file')
}

export function totpCode(secret: string): string {
  return new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret.replace(/\s+/g, '').toUpperCase()),
  }).generate()
}

export function entraCredentials(): { user: string; password: string } {
  const user = process.env.ENTRA_TEST_USERNAME
  const password = process.env.ENTRA_TEST_PASSWORD
  if (!user || !password) throw new Error('ENTRA_TEST_USERNAME and ENTRA_TEST_PASSWORD are required')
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

/** Full-page Microsoft sign-in (email, password, TOTP, stay signed in: No). */
export async function signInMicrosoft(page: Page): Promise<void> {
  const { user, password } = entraCredentials()
  const email = page.getByRole('textbox', { name: /email|phone|skype/i }).first()
  await email.waitFor({ timeout: 45_000 })
  await email.fill(user)
  await page.getByRole('button', { name: /next|submit/i }).first().click()
  const pw = page.getByRole('textbox', { name: /password/i }).first()
  await pw.waitFor({ timeout: 45_000 })
  await pw.fill(password)
  await page.getByRole('button', { name: /sign in/i }).click()

  const another = page.getByText(/can.?t use my microsoft authenticator app right now/i).first()
  if (await visible(another, 10_000)) await another.click()
  const option = page.getByText('Use a verification code', { exact: true }).first()
  if (await visible(option, 10_000)) await option.click()
  const code = page.locator('input[name="otc"]').or(page.getByRole('textbox')).first()
  await code.waitFor({ timeout: 45_000 })
  await code.fill(totpCode(entraTotpSecret()))
  await page.getByRole('button', { name: /verify|sign in|next|submit/i }).first().click()
  const stay = page.getByRole('button', { name: /^no$/i })
  if (await visible(stay, 8_000)) await stay.click()
}
