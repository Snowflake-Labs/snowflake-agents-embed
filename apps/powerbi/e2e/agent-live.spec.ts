import { test, expect } from '@playwright/test'
import { ask, openReport } from './helpers/embed.js'
import { EMBED_SKIP_REASON, embedTestsEnabled } from './load-env.js'

test.skip(!embedTestsEnabled(), EMBED_SKIP_REASON)

// Needs a dev (shared-secret) .pbiviz whose POWERBI_EDGE_URL points at a real SPCS-backed edge.
test('@live the real agent answers a question about the report', async ({ page }) => {
  const frame = await openReport(page)
  await ask(frame, 'In one sentence, which fields are in this report?')
  await expect(frame.locator('.turn-assistant').last()).toHaveText(/\S{3,}/, { timeout: 240_000 })
})
