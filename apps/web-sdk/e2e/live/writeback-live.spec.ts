// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test'
import { liveAsk, liveMode, liveSkipReason, openLive } from './embedder.js'

// Write-back against the run edge. Needs setFilter in the run server's WEB_SDK_ACTION_CEILING. The agent may answer
// in prose instead of proposing an action; that is recorded as a cap-skip, not a failure. The page's onAction only
// records the action, so nothing outside the test page changes.
test('@live a proposed setFilter reaches onAction once', async ({ page }) => {
  const skip = liveSkipReason(liveMode())
  test.skip(skip !== null, skip ?? '')
  const live = await openLive(page, { allowedActions: ['setFilter'], context: { page: 'orders', filters: {} } })
  await liveAsk(live.app, 'Filter this page to the South region.')
  const turn = live.app.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/, { timeout: 150_000 })
  const actions = await live.actions()
  if (actions.length === 0) {
    test.info().annotations.push({ type: 'cap-skip', description: 'the agent proposed no web-action' })
    test.skip(true, 'the agent proposed no web-action')
  }
  expect(actions).toHaveLength(1)
  expect(actions[0].kind).toBe('setFilter')
})
