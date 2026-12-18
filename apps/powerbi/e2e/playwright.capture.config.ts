import { defineConfig } from '@playwright/test'
import { resolve } from 'node:path'
import { USER_STATE_FILE, loadEnvFile, loadRepoEnv } from './load-env.js'

loadRepoEnv()
// POWERBI_EDGE_URL (mocked error shots intercept the live edge origin). Workers inherit this env.
loadEnvFile(resolve(process.cwd(), 'apps/powerbi/.env'))

// Docs screenshots and GIF as the signed-in Entra test user (real app.powerbi.com, gateway visual).
// Run from the repo root: npx --prefix apps/powerbi/e2e playwright test -c apps/powerbi/e2e/playwright.capture.config.ts
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  use: { viewport: { width: 1600, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1', ignoreHTTPSErrors: true },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    { name: 'capture', testMatch: /docs-capture\.spec\.ts/, dependencies: ['setup'], use: { storageState: USER_STATE_FILE } },
  ],
})
