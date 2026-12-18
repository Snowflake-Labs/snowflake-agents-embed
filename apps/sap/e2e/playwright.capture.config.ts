import { defineConfig } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()
process.env.E2E_HOST = 'sap'

// Docs screenshots. `errors` is credential-free (harness); `live` signs in to the CAL launchpad as SFA_E2E_AGT.
// Run from the repo root: npx playwright test -c apps/sap/e2e/playwright.capture.config.ts --project=errors|live
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 400_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/capture',
  use: { viewport: { width: 1600, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1', ignoreHTTPSErrors: true },
  projects: [
    {
      name: 'errors',
      testMatch: /docs-capture\.spec\.ts/,
      grep: /@errors/,
      use: { viewport: { width: 520, height: 560 }, launchOptions: { args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] } },
    },
    { name: 'live', testMatch: /docs-capture\.spec\.ts/, grep: /@live/ },
  ],
})
