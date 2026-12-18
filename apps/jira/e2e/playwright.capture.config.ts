import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { JIRA_AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

// Docs screenshots for docs/jira/images. `errors` is credential-free (the harness build); `live` uses the saved Atlassian
// session, the deployed app on JIRA_E2E_SITE (and JIRA_E2E_JSM_SITE) and throwaway SFAGT*/SFJSM* data it deletes again.
// Run from the repo root: npm run build:jira:harness && npx playwright test -c apps/jira/e2e/playwright.capture.config.ts --project=errors|live
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/capture',
  use: { viewport: { width: 1400, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1', ignoreHTTPSErrors: true },
  projects: [
    {
      name: 'errors',
      testMatch: /docs-capture\.spec\.ts/,
      grep: /@errors/,
      use: { viewport: { width: 520, height: 560 }, launchOptions: { args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] } },
    },
    {
      name: 'live',
      testMatch: /docs-capture\.spec\.ts/,
      grep: /@live/,
      use: existsSync(JIRA_AUTH_FILE) ? { storageState: JIRA_AUTH_FILE } : {},
    },
  ],
})
