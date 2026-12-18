import { defineConfig } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()
process.env.E2E_HOST = 'sap'

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/artifacts',
  reporter: [['list'], ['html', { outputFolder: 'results/html', open: 'never' }]],
  use: { ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    // T1: real build, fake Fiori launchpad page, mocked API. No creds; runs on every PR.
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
    // T2: the CAL S/4HANA launchpad (needs SAP_BASE_URL and the SFA_E2E_* users; skips otherwise). Not part of e2e:sap:pr.
    { name: 'live', testMatch: /live\/.*\.spec\.ts/, timeout: 400_000, use: { headless: true } },
  ],
})
