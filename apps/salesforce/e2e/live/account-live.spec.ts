import { expect, test } from '@playwright/test'
import { salesforceLightningHost } from '../../../../e2e/shared/hosts/salesforce.js'

// Real agent against the deployed component on an Account record page. Read-only: asks, never writes.
// Run: npx playwright test --config apps/salesforce/e2e/playwright.config.ts --project=live
test('@live account page: the agent answers using the record context', async ({ page }) => {
  const app = await salesforceLightningHost(process.env.E2E_AUTH_MODE ?? 'worker').open(page)
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await box.click()
  await box.fill('In one sentence, which account am I looking at?')
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  const turn = app.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  await expect(turn).not.toHaveText('')
})
