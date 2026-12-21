import { defineConfig } from '@playwright/test'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { SF_AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()
// SALESFORCE_EDGE_URL lives in apps/salesforce/.env; the write-back shot routes the live edge's /api/agent/run.
try {
  for (const line of readFileSync(resolve(process.cwd(), 'apps/salesforce/.env'), 'utf8').split('\n')) {
    const m = /^(SALESFORCE_EDGE_URL)=(.*)$/.exec(line.trim())
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
} catch {}

// Docs screenshots and GIF. `errors` is credential-free (T1 harness); `live` uses the saved Lightning session.
// Run from the repo root: npx playwright test -c apps/salesforce/e2e/playwright.capture.config.ts --project=errors|live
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
      use: {
        viewport: { width: 520, height: 560 },
        launchOptions: { args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] },
      },
    },
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/ },
    { name: 'live', testMatch: /docs-capture\.spec\.ts/, grep: /@live/, dependencies: ['setup'], use: { storageState: SF_AUTH_FILE } },
  ],
})
