// Shared by the live specs: credentials from .env.test, the FLP form login and loading the plugin component.
import { type Page } from '@playwright/test'

export const base = process.env.SAP_BASE_URL?.replace(/\/$/, '')
export const client = process.env.SAP_CLIENT ?? '100'
export const creds = (who: 'AGT' | 'NOR' | 'UNM') => ({ user: process.env[`SFA_E2E_${who}_USER`], password: process.env[`SFA_E2E_${who}_PASSWORD`] })
export const live = Boolean(base && creds('AGT').user && creds('AGT').password)


export async function login(page: Page, who: 'AGT' | 'NOR' | 'UNM') {
  const { user, password } = creds(who)
  await page.goto(`/sap/bc/ui2/flp?sap-client=${client}`, { waitUntil: 'networkidle' })
  // The logon page attaches its handlers late on a slow system: a click before that does nothing, so submit again until the shell loads.
  const shell = () => page.waitForFunction(() => Boolean((window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container), null, { timeout: 20_000 })
  for (let attempt = 0; ; attempt++) {
    await page.locator('#USERNAME_FIELD-inner').fill(user!)
    await page.locator('#PASSWORD_FIELD-inner').fill(password!)
    await page.locator('#PASSWORD_FIELD-inner').press('Enter')
    try {
      await shell()
      return
    } catch (err) {
      if (attempt >= 3 || !(await page.locator('#LOGIN_LINK').count())) throw err
    }
  }
}

export const loadPlugin = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const w = window as unknown as { sap: { ui: { require: (m: string[], ok: (c: { create: (o: unknown) => Promise<unknown> }) => void, fail: (e: unknown) => void) => void } } }
        const timer = setTimeout(() => resolve('timeout'), 40_000)
        const done = (msg: string) => { clearTimeout(timer); resolve(msg) }
        w.sap.ui.require(
          ['sap/ui/core/Component'],
          (C) => { C.create({ name: 'zsfagents.ui', url: '/sap/bc/ui5_ui5/sap/zsfagents_ui', manifest: true, componentData: {} }).then(() => done('ok'), (e) => done(`create failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`)) },
          (e) => done(`require failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`),
        )
      }),
  )

