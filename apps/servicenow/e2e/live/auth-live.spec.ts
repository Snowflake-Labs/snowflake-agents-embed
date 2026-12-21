import { expect, test } from '@playwright/test'
import { scope, userCreds } from '../load-env.js'
import { openBridge } from './chat.js'
import { e2eIncident, query } from './instance.js'

// One sign-in per run mode (E2E_AUTH_MODE): the bridge page mints the mode's edge session and /api/agents answers.
// snowflake-oauth signs in through the popup with SNOWFLAKE_E2E_USER / SNOWFLAKE_E2E_PASSWORD (skipped without them).
const mode = process.env.E2E_AUTH_MODE ?? 'external-oauth'
const ROUTE: Record<string, string> = {
  'external-oauth': '/session/jwt',
  'snowflake-oauth': '/session/oauth',
  pat: '/session/service',
  'keypair-service': '/session/service',
}

test(`@live auth ${mode}: the edge session is minted the ${mode} way and the API answers`, async ({ page, context }) => {
  const route = ROUTE[mode]
  test.skip(!route, `unknown mode ${mode}`)
  const minted = page.waitForResponse((r) => new URL(r.url()).pathname === route && r.request().method() === 'POST', { timeout: 120_000 })
  if (mode === 'snowflake-oauth') {
    const user = process.env.SNOWFLAKE_E2E_USER
    const password = process.env.SNOWFLAKE_E2E_PASSWORD
    test.skip(!user || !password, 'SNOWFLAKE_E2E_USER / SNOWFLAKE_E2E_PASSWORD not set')
    const { bridgeUrl } = await import('../load-env.js')
    await page.goto(bridgeUrl({ table: 'incident', sys_id: await e2eIncident() }))
    const app = page.frameLocator('iframe.sfa-frame').first()
    const popupP = context.waitForEvent('page', { timeout: 60_000 })
    await app.getByRole('button', { name: /sign in|try again|retry/i }).first().click()
    const popup = await popupP
    await popup.locator('input[name="username"], #username').first().fill(user!)
    await popup.locator('input[name="password"], #password').first().fill(password!)
    await popup.locator('button[type="submit"], input[type="submit"]').first().click()
    await popup.getByRole('button', { name: /allow|accept/i }).click({ timeout: 15_000 }).catch(() => {})
  } else {
    await openBridge(page, { table: 'incident', sys_id: await e2eIncident() })
  }
  const res = await minted
  expect(res.status()).toBe(200)
  if (mode === 'external-oauth') {
    // The JWT's sub is what External OAuth maps to LOGIN_NAME: it must be the agent user's configured claim column
    // (x_<scope>.jwt_user_claim, default user_name). Read the property; never toggle it here. The token is not logged.
    const jwt = String((res.request().postDataJSON() as { token?: string }).token ?? '')
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8') || '{}') as { sub?: string }
    const [prop] = await query('sys_properties', `name=${scope()}.jwt_user_claim`, ['value'])
    const column = prop?.value?.trim() || 'user_name'
    const [me] = await query('sys_user', `user_name=${userCreds('agent').name}`, [column])
    expect(me?.[column], `sys_user.${column} of the agent user`).toBeTruthy()
    expect(claims.sub, `JWT sub (${column})`).toBe(me![column])
  }
  if (mode !== 'snowflake-oauth') return
  await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 60_000 })
})
