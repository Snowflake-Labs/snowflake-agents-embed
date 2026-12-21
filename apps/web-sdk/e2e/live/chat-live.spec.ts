// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test'
import { liveAsk, liveMode, liveSkipReason, openLive } from './embedder.js'

// Real agent behind the deployed run edge, framed by its real /sdk.js on an allowed embedder origin. Read-only.
// Run through apps/web-sdk/e2e/run-cycle.sh, or: E2E_AUTH_MODE=pat npx playwright test --config apps/web-sdk/e2e/playwright.config.ts --project=live
test('@live the agent answers, using the page context', async ({ page }) => {
  const mode = liveMode()
  const skip = liveSkipReason(mode)
  test.skip(skip !== null, skip ?? '')
  const live = await openLive(page, { context: { page: 'orders', region: 'West' } })
  await liveAsk(live.app, 'In one sentence, which region is this page filtered to?')
  const turn = live.app.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  await expect(turn).not.toHaveText('')
  if (mode === 'embedder-jwt' || mode === 'oidc') expect(await live.tokenCalls()).toBeGreaterThan(0)
  else expect(await live.tokenCalls()).toBe(0)
})
