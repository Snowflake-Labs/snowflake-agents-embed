import { existsSync } from 'node:fs'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { SF_AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

const hasAuth = existsSync(SF_AUTH_FILE)
const localPat = process.env.E2E_SALESFORCE_LOCAL === '1'
process.env.E2E_HOST = 'salesforce'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'worker')

const localPatServers: NonNullable<PlaywrightTestConfig['webServer']> & unknown[] = [
  {
    command: 'npm run dev -w packages/salesforce-server',
    url: 'http://127.0.0.1:3017/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { SALESFORCE_AUTH_MODE: 'local-pat', PORT: '3017', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
  },
  {
    command: 'npm run dev -w packages/salesforce -- --host localhost --port 5176',
    url: 'http://localhost:5176/',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { SALESFORCE_DEV_SERVER_URL: 'http://127.0.0.1:3017', VITE_SALESFORCE_AUTH_MODE: 'local-pat', VITE_ALLOW_LOCAL_PARENT: '1', ALLOW_LOCAL_PAT_BUILD: '1' },
  },
]

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/artifacts',
  reporter: [['list'], ['html', { outputFolder: 'results/html', open: 'never' }], ['../../../e2e/shared/scorecard-reporter.ts']],
  use: { ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: localPat ? localPatServers : undefined,
  projects: [
    // T1: real build, fake LWC parent, mocked API. No creds; runs on every PR.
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
    // T1: the real Node edge process in front of a stub SPCS upstream. API only.
    { name: 'edge-local', testMatch: /edge-local\/.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 10_000 } },
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/, timeout: 300_000, use: { headless: process.env.PLAYWRIGHT_HEADED !== '1' } },
    // Shared F1-F10 in the real Lightning page. Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      dependencies: ['setup'],
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { storageState: hasAuth ? SF_AUTH_FILE : undefined, headless: process.env.PLAYWRIGHT_HEADED !== '1', acceptDownloads: true },
    },
    // Same suite against local-pat (E2E_SALESFORCE_LOCAL=1 starts salesforce-server and Vite). No Salesforce login.
    {
      name: 'features-local-pat',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: {
        headless: true,
        acceptDownloads: true,
        viewport: { width: 520, height: 820 },
        // The fake parent is a routed public-looking origin framing a loopback SPA; Chromium's LNA check blocks that.
        launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] },
      },
    },
    {
      name: 'live',
      dependencies: ['setup'],
      testMatch: /live\/.*\.spec\.ts/,
      grep: /@live/,
      retries: 1,
      timeout: 300_000,
      use: { storageState: hasAuth ? SF_AUTH_FILE : undefined, headless: process.env.PLAYWRIGHT_HEADED !== '1' },
    },
  ],
})
