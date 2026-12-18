import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { EMBED_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  retries: 1,
  globalSetup: process.env.E2E_RUN_EMBED !== '1' || (existsSync(EMBED_FILE) && process.env.E2E_SKIP_PUBLISH === '1') ? undefined : './global-setup.ts',
  use: { viewport: { width: 1400, height: 900 }, headless: process.env.PLAYWRIGHT_HEADED !== '1' },
  projects: [
    {
      // Mocked edge (canned powerbi-action blocks) against the SP-published report.
      name: 'mocked',
      testMatch: /(writeback|context|ceiling)\.spec\.ts/,
    },
    {
      // Real LLM via a dev (shared-secret) build against real SPCS. Lenient asserts.
      name: 'live',
      testMatch: /agent-live\.spec\.ts/,
      grep: /@live/,
      timeout: 300_000,
    },
  ],
})
