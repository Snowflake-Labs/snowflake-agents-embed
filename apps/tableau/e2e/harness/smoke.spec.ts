import { expect, test } from '@playwright/test'
import { harnessAsk, openHarness } from './harness.js'

test('boots signed in and answers a mocked turn', async ({ page }) => {
  const h = await openHarness(page)
  await harnessAsk(page, 'hello')
  await expect(page.locator('.turn-assistant').last()).toContainText('Hello from the harness.')
  expect(h.callsTo('POST', '/api/agent/run')).toHaveLength(1)
})
