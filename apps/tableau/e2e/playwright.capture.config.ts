import { defineConfig } from '@playwright/test'
import { AUTH_FILE, loadRepoEnv } from './load-env.js'
loadRepoEnv()
export default defineConfig({
  testDir: '.',
  testMatch: /docs-capture\.spec\.ts/,
  workers: 1,
  expect: { timeout: 30_000 },
  use: { ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 }, storageState: AUTH_FILE, headless: true },
})
