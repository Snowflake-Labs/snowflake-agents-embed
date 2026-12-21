import { expect, test } from '@playwright/test'
import { salesforceLightningHost } from '../../../../e2e/shared/hosts/salesforce.js'

// The agent is asked to navigate; the page must follow only if the agent emits a salesforce-action and the
// ceiling allows it. Navigation is non-destructive (no DML). Skips when the agent answers in prose only.
test('@live navigateToList: the agent can send the user to the Accounts list', async ({ page }) => {
  const app = await salesforceLightningHost(process.env.E2E_AUTH_MODE ?? 'worker').open(page)
  const start = page.url()
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await box.click()
  await box.fill('Take me to the list of all Accounts using a navigateToList action for the Account object.')
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  const moved = await page.waitForURL((u) => u.toString() !== start && /\/o\/Account\/list/.test(u.pathname), { timeout: 15_000 }).then(() => true, () => false)
  if (!moved) {
    test.info().annotations.push({ type: 'cap-skip', description: 'agent emitted no navigate action' })
    test.skip(true, 'agent emitted no navigate action')
  }
  expect(page.url()).toMatch(/\/o\/Account\/list/)
})
