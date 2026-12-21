import { defineConfig } from '@playwright/test'
import { SLACK_AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

// Docs screenshots and GIF. `errors` is credential-free; `live` uses the saved app.slack.com session.
// Run from the repo root: npx playwright test -c apps/slack/e2e/playwright.capture.config.ts --project=errors|live
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  use: { viewport: { width: 1600, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1', ignoreHTTPSErrors: true },
  projects: [
    { name: 'errors', testMatch: /docs-capture\.spec\.ts/, grep: /@errors/, use: { viewport: { width: 1000, height: 700 } } },
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/, timeout: 300_000 },
    { name: 'live', testMatch: /docs-capture\.spec\.ts/, grep: /@live/, dependencies: ['setup'], use: { storageState: SLACK_AUTH_FILE } },
  ],
})
