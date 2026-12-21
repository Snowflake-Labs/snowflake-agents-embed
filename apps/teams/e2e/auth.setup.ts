import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup } from '@playwright/test'
import { AUTH_FILE } from './load-env.js'
import { TEAMS_URL, answerMfa, preferWebApp, teamsCredentials, totpSecret } from './helpers/teams.js'

setup.setTimeout(240_000)

setup('sign in to Teams', async ({ page }) => {
  const ageMs = (() => { try { return Date.now() - statSync(AUTH_FILE).mtimeMs } catch { return Infinity } })()
  setup.skip(ageMs < 6 * 3_600_000 && process.env.E2E_FORCE_SIGNIN !== '1', 'storage state under 6h old')
  const { user, password } = teamsCredentials()
  const secret = totpSecret()

  await page.goto(TEAMS_URL, { waitUntil: 'domcontentloaded' })
  const email = page.getByRole('textbox', { name: /email|phone|skype/i }).first()
  await email.waitFor({ timeout: 45_000 })
  await email.fill(user)
  await page.getByRole('button', { name: /next/i }).click()
  const pw = page.getByRole('textbox', { name: /password/i }).first()
  await pw.waitFor({ timeout: 45_000 })
  await pw.fill(password)
  await page.getByRole('button', { name: /sign in/i }).click()

  await answerMfa(page, secret)

  await preferWebApp(page)
  mkdirSync(dirname(AUTH_FILE), { recursive: true })
  await page.context().storageState({ path: AUTH_FILE })
})
