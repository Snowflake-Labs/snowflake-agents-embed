import { defineConfig } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()

// Docs screenshots and GIF. `errors` is credential-free (harness); `live` uses the saved e2e agent session.
// Run from the repo root: npx playwright test -c apps/servicenow/e2e/playwright.capture.config.ts --project=errors|live
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  use: { viewport: { width: 1600, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1', ignoreHTTPSErrors: true },
  projects: [
    {
      name: 'errors',
      testMatch: /docs-capture\.spec\.ts/,
      grep: /@errors/,
      use: { viewport: { width: 520, height: 560 } },
    },
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/ },
    { name: 'live', testMatch: /docs-capture\.spec\.ts/, grep: /@live/ },
  ],
})
