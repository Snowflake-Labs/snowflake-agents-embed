import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup, expect, type Frame, type Locator } from '@playwright/test'
import * as OTPAuth from 'otpauth'
import { AUTH_FILE, cloudUrl, tableauCredentials } from './load-env.js'


function totpCode(secret: string): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret.replace(/\s+/g, '').toUpperCase()),
  })
  return totp.generate()
}

setup.setTimeout(300_000)

setup('sign in to Tableau Cloud', async ({ page }) => {
  // Reuse a recent session; E2E_FORCE_SIGNIN=1 always signs in again.
  const ageMs = (() => { try { return Date.now() - statSync(AUTH_FILE).mtimeMs } catch { return Infinity } })()
  setup.skip(ageMs < 6 * 3_600_000 && process.env.E2E_FORCE_SIGNIN !== '1', 'storage state under 6h old')
  const { user, password, totpSecret } = tableauCredentials()

  mkdirSync(dirname(AUTH_FILE), { recursive: true })
  await page.goto(cloudUrl(), { waitUntil: 'domcontentloaded' })

  // The login form starts in a child frame and later steps move to the top-level page
  // (id.tableau.com), so every step looks for its element in whichever frame shows it.
  // A freshly published workbook has no saved data credential: Tableau shows "Always connect using". Pick the user's
  // saved key-pair credential (the first real option), which Tableau then keeps for the workbook.
  const pickSavedCredential = async () => {
    for (const f of page.frames()) {
      const sel = f.locator('select').filter({ hasText: /Choose/ }).first()
      if (!(await sel.isVisible().catch(() => false))) continue
      const labels = await sel.locator('option').allTextContents().catch(() => [] as string[])
      const label = labels.find((t) => t.trim() && !/^choose/i.test(t.trim()))
      if (label) await sel.selectOption({ label }).catch(() => undefined)
    }
  }
  const hasExt = () => page.frames().some((f) => f.url().includes('agents-embed-tableau'))
  const visibleIn = async (make: (f: Frame) => Locator, timeout: number): Promise<Locator | undefined> => {
    const deadline = Date.now() + timeout
    do {
      for (const f of page.frames()) {
        const loc = make(f).first()
        if (await loc.isVisible().catch(() => false)) return loc
      }
      await page.waitForTimeout(500)
    } while (Date.now() < deadline)
    return undefined
  }
  const need = async (what: string, make: (f: Frame) => Locator, timeout = 60_000): Promise<Locator> => {
    const loc = await visibleIn(make, timeout)
    if (!loc) throw new Error(`Tableau sign-in: ${what} did not appear`)
    return loc
  }

  const usernameBox = (f: Frame) => f.getByRole('textbox', { name: /username|email/i })
  const deadline = Date.now() + 150_000
  let onLogin = false
  while (Date.now() < deadline) {
    await pickSavedCredential()
    if (hasExt()) {
      await page.context().storageState({ path: AUTH_FILE })
      return
    }
    if (await visibleIn(usernameBox, 0)) {
      onLogin = true
      break
    }
    await page.waitForTimeout(500)
  }
  if (!onLogin) throw new Error('Neither the Overview extension nor a Tableau login form appeared')

  await (await need('username', usernameBox)).fill(user)
  await (await need('Sign In', (f) => f.getByRole('button', { name: 'Sign In', exact: true }))).click()

  const identity = (f: Frame) => f.getByRole('heading', { name: 'Verify Your Identity' })
  const passwordBox = (f: Frame) => f.getByRole('textbox', { name: 'Password' })
  // Tableau may go straight to MFA (no password step) for an already-trusted identity.
  const next = await need('password or MFA prompt', (f) => passwordBox(f).or(identity(f)))
  if (await visibleIn(passwordBox, 0)) {
    const idPassword = next
    const idEmail = await visibleIn((f) => f.getByRole('textbox', { name: 'Email' }), 0)
    if (idEmail) await idEmail.fill(user)
    await idPassword.click()
    await idPassword.fill('')
    await idPassword.pressSequentially(password, { delay: 15 })
    // Typing can drop or remap a character (keyboard layout, a key handler); then Tableau gets another password and
    // the attempt counts toward the lockout. Compare, fall back to fill, and never submit a mismatch.
    if ((await idPassword.inputValue()) !== password) await idPassword.fill(password)
    const typed = await idPassword.inputValue()
    if (typed !== password) {
      throw new Error(`Tableau password field holds ${typed.length} characters, not the ${password.length} of TABLEAU_PASSWORD; not submitted`)
    }
    await (await need('Sign In', (f) => f.getByRole('button', { name: 'Sign In', exact: true }))).click()
  }

  const codeBox = (f: Frame) => f.getByRole('textbox', { name: /verification code|one-time|mfa|code/i })
    .or(f.locator('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[name="code"]'))
  // A locked Tableau ID or a rejected password shows a banner instead of MFA; say so, since every further attempt
  // counts toward (or extends) the lockout.
  const locked = (f: Frame) => f.getByText(/tried logging in too many times|account has been locked/i)
  const rejected = (f: Frame) => f.getByText(/unable to sign you in/i)
  await need('MFA prompt', (f) => identity(f).or(codeBox(f)).or(locked(f)).or(rejected(f)))
  const fix = 'put it in the root .env TABLEAU_PASSWORD, run apps/tableau/scripts/sync-env.sh --refresh=TABLEAU_PASSWORD, then re-run.'
  if (await visibleIn(locked, 0)) {
    throw new Error(`Tableau sign-in: the Tableau ID is locked (too many sign-ins). Change its password (Forgot password), ${fix} Do not retry before that.`)
  }
  if (await visibleIn(rejected, 0)) {
    throw new Error(
      `Tableau sign-in: Tableau rejected TABLEAU_USERNAME/TABLEAU_PASSWORD from apps/tableau/.env.test. Sign in by hand once to confirm the ` +
        `password, ${fix} Repeated attempts lock the Tableau ID.`,
    )
  }

  if (totpSecret) {
    // "Built-In Authenticator" also matches /authenticator/ but needs a paired device; pick the OTP generator.
    const chooser = await visibleIn((f) => f.getByRole('button', { name: /one-time password generator/i }), 5_000)
    if (!chooser) {
      const other = await visibleIn((f) => f.getByRole('button', { name: 'Choose Another Verification Method' }), 0)
      if (other) {
        await other.click()
        await (await need('OTP method', (f) => f.getByRole('button', { name: /one-time password generator/i }))).click()
      }
    } else {
      await chooser.click()
    }
    // A code entered near the end of its 30 s window can be rejected; retry with the next window's code.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 1_000)
      const box = await need('verification code box', codeBox, 20_000)
      await box.fill(totpCode(totpSecret))
      const verify = await visibleIn((f) => f.getByRole('button', { name: /verify|sign in|continue|submit/i }), 3_000)
      if (verify && await verify.isEnabled().catch(() => false)) await verify.click()
      else await box.press('Enter')
      const rejected = await visibleIn((f) => f.getByText(/code is invalid or expired/i), 8_000)
      if (!rejected) break
      if (attempt === 2) throw new Error('Tableau rejected the TOTP code 3 times; check TABLEAU_TOTP_SECRET and the clock')
    }
  } else {
    // Headed setup: complete MFA in the open window (authenticator / TOTP / email).
    console.log('Complete Tableau Cloud MFA in the browser window. Waiting for the Overview view…')
  }

  await expect.poll(async () => { await pickSavedCredential(); return hasExt() }, { timeout: 90_000, message: 'Overview extension frame after sign-in' }).toBe(true)
  await page.context().storageState({ path: AUTH_FILE })
})
