// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()

process.env.E2E_HOST = 'web-sdk'
process.env.E2E_MODE = process.env.E2E_AUTH_MODE ?? 'harness'

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/artifacts',
  reporter: [['list'], ['html', { outputFolder: 'results/html', open: 'never' }], ['../../../e2e/shared/scorecard-reporter.ts']],
  use: { ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    // T1: the real SPA build and the real UMD SDK in a fake embedder page, mocked API. No creds; runs on every PR.
    {
      name: 'harness',
      testMatch: /harness\/.*\.spec\.ts/,
      timeout: 60_000,
      expect: { timeout: 10_000 },
      use: {
        headless: true,
        viewport: { width: 520, height: 820 },
        permissions: ['clipboard-read', 'clipboard-write'],
        launchOptions: { args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] },
      },
    },
    // T1: the real Node edge process in front of a stub SPCS upstream. HTTP only.
    { name: 'edge-local', testMatch: /edge-local\/.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 10_000 } },
    // T3: a deployed run edge and the real agent (run-cycle.sh). Never on PRs.
    { name: 'live', testMatch: /live\/.*\.spec\.ts/, grep: /@live/, retries: 1, timeout: 300_000, use: { headless: true } },
  ],
})
