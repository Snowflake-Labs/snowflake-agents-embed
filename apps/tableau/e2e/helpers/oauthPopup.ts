import { expect, type Frame, type Locator, type Page } from '@playwright/test'
import * as OTPAuth from 'otpauth'
import {
  entraCredentials,
  snowflakeOauthCredentials,
} from '../load-env.js'
import { readTotpSecret } from './totp.js'
import { composer, type Ext } from './extension.js'

function totpCode(secret: string): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret.replace(/\s+/g, '').toUpperCase()),
  })
  return totp.generate()
}

async function visible(page: Page, make: (root: Page | Frame) => Locator, timeout: number): Promise<Locator | undefined> {
  const deadline = Date.now() + timeout
  do {
    for (const root of [page, ...page.frames()] as Array<Page | Frame>) {
      const loc = make(root).first()
      if (await loc.isVisible().catch(() => false)) return loc
    }
    try {
      await page.waitForTimeout(250)
    } catch {
      return undefined
    }
  } while (Date.now() < deadline)
  return undefined
}

async function fillSnowflake(popup: Page): Promise<void> {
  const { user, password } = snowflakeOauthCredentials()
  const userBox = await visible(popup, (r) => r.getByRole('textbox', { name: /username|login|email/i }).or(r.locator('input[name="username"], input[name="id"]')), 60_000)
  if (!userBox) throw new Error('Snowflake login: username field did not appear')
  await userBox.fill(user)
  const passBox = await visible(popup, (r) => r.getByLabel(/password/i).or(r.locator('input[type="password"]')), 20_000)
  if (passBox) await passBox.fill(password)
  const signIn = await visible(popup, (r) => r.getByRole('button', { name: /sign in|log in|submit|continue/i }), 10_000)
  if (signIn) await signIn.click()
  const totpSecret = readTotpSecret('snowflake')
  if (totpSecret) {
    const passkey = await visible(popup, (r) => r.getByText(/verify with passkey/i), 8_000)
    if (passkey) {
      await popup.getByRole('link', { name: /^back$/i }).or(popup.getByText(/^back$/i)).first().click()
      await popup.screenshot({ path: 'apps/tableau/e2e/results/mfa-methods.png' }).catch(() => {})
      const method = await visible(popup, (r) => r.getByText(/authenticator/i), 10_000)
      if (method) await method.click()
    }
    const codeBox = await visible(popup, (r) => r.getByRole('textbox', { name: /code|passcode|otp|one-time/i }).or(r.locator('input[autocomplete="one-time-code"], input[name="passcode"]')), 15_000)
    if (codeBox) {
      await codeBox.fill(totpCode(totpSecret))
      const verify = await visible(popup, (r) => r.getByRole('button', { name: /verify|continue|submit|sign in/i }), 5_000)
      if (verify) await verify.click()
    }
  }
  const allow = await visible(popup, (r) => r.getByRole('button', { name: /allow|consent|authorize/i }), 15_000)
  if (allow) await allow.click()
}

async function fillEntra(popup: Page): Promise<void> {
  const { user, password, totpSecret } = entraCredentials()
  const userBox = await visible(popup, (r) => r.getByRole('textbox', { name: /email|phone|skype|username/i }).or(r.locator('input[type="email"], input[name="loginfmt"]')), 60_000)
  if (!userBox) {
    const host = (() => { try { return new URL(popup.url()).host } catch { return 'unknown' } })()
    const heading = await popup.locator('h1, [role="heading"], #errorText, .error').first().innerText({ timeout: 2_000 }).catch(() => '')
    await popup.screenshot({ path: 'apps/tableau/e2e/results/entra-popup-failure.png' }).catch(() => {})
    throw new Error(`Entra login: username field did not appear (popup host ${host}, heading "${heading.slice(0, 160)}")`)
  }
  await userBox.fill(user)
  const next = await visible(popup, (r) => r.getByRole('button', { name: /^Next$/i }), 10_000)
  if (next) await next.click()
  const tapBox = await visible(
    popup,
    (r) => r.getByRole('textbox', { name: /temporary access pass/i }).or(r.getByLabel(/temporary access pass/i)),
    8_000,
  )
  const passBox = await visible(popup, (r) => r.getByLabel(/^Password$/i).or(r.locator('input[type="password"], input[name="passwd"]')), tapBox ? 2_000 : 30_000)
  if (tapBox) await tapBox.fill(password)
  else if (passBox) await passBox.fill(password)
  else throw new Error('Entra login: password / Temporary Access Pass field did not appear')
  const signIn = await visible(popup, (r) => r.getByRole('button', { name: /sign in|submit|^Next$/i }), 10_000)
  if (signIn) await signIn.click()
  const skipMfa = await visible(
    popup,
    (r) =>
      r.getByRole('button', { name: /skip for now|skip setup|i want to set up later/i }).or(
        r.getByRole('link', { name: /skip for now|skip setup|set up later/i }),
      ),
    8_000,
  )
  if (skipMfa) await skipMfa.click()
  if (totpSecret) {
    const cantUse = await visible(
      popup,
      (r) => r.getByRole('link', { name: /can't use my microsoft authenticator|can.t use my/i }).or(r.locator('#signInAnotherWay')),
      8_000,
    )
    if (cantUse) {
      await cantUse.click()
      const useCode = await visible(
        popup,
        (r) => r.getByText(/verification code/i).or(r.locator('[data-value="PhoneAppOTP"]')),
        10_000,
      )
      if (useCode) await useCode.click()
    }
    const codeBox = await visible(popup, (r) => r.getByRole('textbox', { name: /code|otp|one-time/i }).or(r.locator('input[name="otc"]')), 20_000)
    if (codeBox) {
      await codeBox.fill(totpCode(totpSecret))
      const verify = await visible(popup, (r) => r.getByRole('button', { name: /verify|sign in|yes|submit/i }), 5_000)
      if (verify) await verify.click()
    }
  }
  const stay = await visible(popup, (r) => r.getByRole('button', { name: /^No$/i }), 8_000)
  if (stay) await stay.click()
  const accept = await visible(popup, (r) => r.getByRole('button', { name: /accept|allow|consent|continue/i }), 8_000)
  if (accept) await accept.click()
}

/** Rewrite a JSON POST body and set Content-Length so the server reads the mutated payload. */
export async function rewriteJsonPost(
  page: Page,
  urlMatch: string,
  mutate: (body: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await page.route(urlMatch, async (route) => {
    const payload = JSON.stringify(mutate(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>))
    const headers = { ...route.request().headers(), 'content-length': String(Buffer.byteLength(payload)) }
    await route.continue({ postData: payload, headers })
  })
}

export async function signInIdp(popup: Page, idp: 'snowflake' | 'entra'): Promise<void> {
  if (idp === 'snowflake') await fillSnowflake(popup)
  else await fillEntra(popup)
}

export async function completeIdp(popup: Page, idp: 'snowflake' | 'entra'): Promise<void> {
  if (idp === 'snowflake') await fillSnowflake(popup)
  else await fillEntra(popup)
  await popup.waitForEvent('close', { timeout: 90_000 }).catch(async () => {
    await popup.waitForURL(/\/oauth\/callback|about:blank|close/i, { timeout: 30_000 }).catch(() => {})
  })
}

/** Click Try again in the auth-error panel, complete the IdP popup, wait for the composer. */
export async function connectViaPopup(page: Page, ext: Ext, idp: 'snowflake' | 'entra'): Promise<Page> {
  const retry = ext.locator('.auth-error').getByRole('button', { name: /try again/i })
  await expect(retry).toBeVisible({ timeout: 30_000 })
  const popupPromise = page.waitForEvent('popup', { timeout: 30_000 })
  await retry.click()
  const popup = await popupPromise.catch(async (err) => {
    const msg = await ext.locator('.auth-error').innerText({ timeout: 2_000 }).catch(() => '')
    throw new Error(`sign-in popup did not open; panel says "${msg.replace(/\s+/g, ' ').slice(0, 200)}" (${String(err).split('\n')[0]})`)
  })
  await popup.waitForLoadState('domcontentloaded')
  await completeIdp(popup, idp)
  await expect(composer(ext).first()).toBeEnabled({ timeout: 90_000 })
  return popup
}
