import { existsSync } from 'node:fs'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { authFile, loadRepoEnv } from './load-env.js'

loadRepoEnv()

const agentAuth = authFile('agent')
const hasAuth = existsSync(agentAuth)
const localPat = process.env.E2E_SERVICENOW_LOCAL === '1'
process.env.E2E_HOST = 'servicenow'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'external-oauth')

// features-local-pat: servicenow-server in local-pat (a real SNOWFLAKE_PAT, no ServiceNow) and the SPA on Vite.
const localPatServers: NonNullable<PlaywrightTestConfig['webServer']> & unknown[] = [
  {
    command: 'npm run dev -w packages/servicenow-server',
    url: 'http://127.0.0.1:3018/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { SERVICENOW_AUTH_MODE: 'local-pat', PORT: '3018', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
  },
  {
    command: 'npm run dev -w packages/servicenow -- --host localhost --port 5178',
    url: 'http://localhost:5178/embed/',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { SERVICENOW_DEV_EDGE_URL: 'http://127.0.0.1:3018', VITE_ALLOW_LOCAL_PARENT: '1' },
  },
]

const live = { storageState: hasAuth ? agentAuth : undefined, headless: process.env.PLAYWRIGHT_HEADED !== '1' }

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
    // T1: real build, fake bridge page, mocked API. No creds; runs on every PR.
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
    // Live: /login.do for each test user, saved to e2e/.auth/<user>.json.
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/, timeout: 300_000, use: { headless: process.env.PLAYWRIGHT_HEADED !== '1' } },
    // Shared F1-F10 on the deployed bridge page. Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      dependencies: ['setup'],
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { ...live, acceptDownloads: true },
    },
    // Same suite against local-pat (E2E_SERVICENOW_LOCAL=1 starts servicenow-server and Vite). No ServiceNow login.
    {
      name: 'features-local-pat',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: {
        headless: true,
        acceptDownloads: true,
        viewport: { width: 520, height: 820 },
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
      use: live,
    },
  ],
})
