import { expect, test } from '@playwright/test'
import { authFile, instanceUrl } from '../load-env.js'
import { ask, composer, openBridge, waitDone } from './chat.js'

test.use({ storageState: authFile('employee') })

// An employee in Employee Center. SN_PORTAL_PAGE_URL is a portal page that hosts the "Snowflake Agents Chat"
// widget (e.g. https://<instance>/esc?id=sfagents_chat); without it the bridge page is opened with surface=portal.
test('@live portal: the employee chat answers with the portal surface in context', async ({ page }) => {
  const portalPage = process.env.SN_PORTAL_PAGE_URL?.trim()
  let app
  if (portalPage) {
    const ready = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agents' && r.ok(), { timeout: 90_000 })
    await page.goto(portalPage, { waitUntil: 'domcontentloaded' })
    expect(new URL(portalPage).origin).toBe(instanceUrl())
    app = page.frameLocator('iframe.sfa-widget-frame').first().frameLocator('iframe.sfa-frame').first()
    await expect(composer(app)).toBeVisible({ timeout: 90_000 })
    await ready
  } else {
    app = await openBridge(page, { surface: 'portal', surface_name: 'Employee Center', portal: 'esc' })
  }
  const req = await ask(page, app, 'In one sentence, what can you help me with?')
  expect(req.postData() ?? '').toContain('Surface: Employee Center')
  await expect(await waitDone(app)).not.toHaveText('')
})
