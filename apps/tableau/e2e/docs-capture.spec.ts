import { test } from '@playwright/test'
import { resolve } from 'node:path'
import { cloudUrl, loadRepoEnv } from './load-env.js'
import { composer, openConfigure, openOverview, workerHost } from './helpers/extension.js'

loadRepoEnv()
const OUT = resolve(__dirname, '../../../docs/images')

test('capture docs screenshots (read-only)', async ({ page }) => {
  test.setTimeout(180_000)
  const ext = await openOverview(page, cloudUrl())
  await composer(ext).first().waitFor({ timeout: 60_000 })
  await page.waitForTimeout(1500)
  await page.locator(`iframe[src*="${workerHost()}"]`).first().screenshot({ path: `${OUT}/tableau-extension-ready.png` })

  const { target } = await openConfigure(page)
  await target.getByRole('heading', { name: /Configure Snowflake Agents/i }).waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1000)
  const shot = 'screenshot' in target ? target : page
  await shot.screenshot({ path: `${OUT}/tableau-configure-dialog.png` })
})
