import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

// Docs capture only: npx playwright test -c apps/sigma/e2e/playwright.capture.config.ts (from the repo root).
// Live specs skip when the saved Sigma session (save-session.sh) is missing.
export default defineConfig({
  testDir: '.',
  testMatch: /docs-capture\.spec\.ts/,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  use: {
    ignoreHTTPSErrors: true,
    viewport: { width: 1400, height: 900 },
    storageState: existsSync(AUTH_FILE) ? AUTH_FILE : undefined,
    headless: true,
  },
})
