import { existsSync } from 'node:fs'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

// Feature suite: live modes run in the real Sigma workbook with a saved SSO session; local-pat runs
// the SPA on Vite against a loopback sigma-server with a fake Sigma plugin host.
const localPat = process.env.E2E_SIGMA_LOCAL === '1'
process.env.E2E_HOST = 'sigma'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'live')

// A missing saved session must not break project setup: the specs skip with the fix instead.
const session = existsSync(AUTH_FILE) ? { storageState: AUTH_FILE } : {}
const headless = process.env.PLAYWRIGHT_HEADED !== '1'

const localPatServers: PlaywrightTestConfig['webServer'] = [
  {
    command: 'npm run dev -w packages/sigma-server',
    url: 'http://127.0.0.1:3000/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { SIGMA_AUTH_MODE: 'local-pat', PORT: '3000', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
  },
  {
    command: 'npm run dev -w packages/sigma -- --host localhost --port 5173',
    url: 'http://localhost:5173/',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { VITE_SIGMA_AUTH_MODE: 'local-pat' },
  },
]

export default defineConfig({
  testDir: '.',
  // One persistent workbook and one saved session for every live test: run serially.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: '.out/artifacts',
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: '.out/html', open: 'never' }], ['junit', { outputFile: '.out/junit.xml' }], ['../../../e2e/shared/scorecard-reporter.ts']]
    : [['list'], ['html', { outputFolder: '.out/html', open: 'never' }], ['../../../e2e/shared/scorecard-reporter.ts']],
  use: {
    ignoreHTTPSErrors: true,
    viewport: { width: 1400, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: localPat ? localPatServers : undefined,
  projects: [
    // T1: real build, fake Sigma plugin host, mocked API. No creds; runs on every PR.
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
    // T1: the real Node edge process in front of a stub SPCS upstream. API only, no browser, no creds.
    {
      name: 'edge-local',
      testMatch: /edge-local\/.*\.spec\.ts/,
      timeout: 60_000,
      expect: { timeout: 10_000 },
    },
    // Checks the saved Sigma SSO session (apps/sigma/e2e/save-session.sh). Skips when it is gone, unless
    // SIGMA_E2E_REQUIRE_SESSION=1 (the live workflow), which fails instead.
    {
      name: 'setup',
      testMatch: /(?:^|\/)auth\.setup\.ts$/,
      timeout: 120_000,
      use: { headless, ...session },
    },
    {
      name: 'oauth-setup',
      dependencies: ['setup'],
      testMatch: /(?:^|\/)oauth\.setup\.ts$/,
      timeout: 240_000,
      use: { headless, ...session },
    },
    {
      name: 'auth',
      dependencies: ['setup'],
      testMatch: /auth\/.*\.spec\.ts/,
      retries: 1,
      timeout: 240_000,
      use: { headless, ...session },
    },
    // Smoke of the real workbook: shell, a question, a write-back round trip (sigma-live.spec.ts).
    {
      name: 'cloud',
      dependencies: ['oauth-setup'],
      testMatch: /sigma-live\.spec\.ts/,
      retries: 1,
      timeout: 180_000,
      use: { headless, ...session },
    },
    {
      name: 'mocked',
      dependencies: ['oauth-setup'],
      testMatch: /(writeback-.*|context)\.spec\.ts/,
      retries: 1,
      timeout: 180_000,
      use: { headless, ...session },
    },
    {
      name: 'chat-live',
      dependencies: ['oauth-setup'],
      testMatch: /chat-live\.spec\.ts/,
      retries: 1,
      timeout: 180_000,
      use: { headless, acceptDownloads: true, ...session },
    },
    // Shared feature suite (F1-F10) in the real workbook. Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      dependencies: ['oauth-setup'],
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless, acceptDownloads: true, ...session },
    },
    // Same suite against local-pat (E2E_SIGMA_LOCAL=1 starts sigma-server and Vite). No Sigma login.
    {
      name: 'features-local-pat',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless: true, acceptDownloads: true, viewport: { width: 520, height: 820 } },
    },
    {
      name: 'live',
      dependencies: ['oauth-setup'],
      testMatch: /agent-live(-safety)?\.spec\.ts/,
      grep: /@live/,
      retries: 1,
      timeout: 300_000,
      use: { headless, ...session },
    },
    {
      name: 'history',
      dependencies: ['oauth-setup'],
      testMatch: /e2e\/history\.spec\.ts$/,
      retries: 1,
      timeout: 300_000,
      use: { headless, ...session },
    },
    // Self-hosted Node edge: run with E2E_AUTH_MODE=node (overlay .env.e2e.node sets SIGMA_EDGE_URL).
    {
      name: 'node-edge',
      dependencies: ['oauth-setup'],
      testMatch: /auth\/(common|edge-security)\.spec\.ts$/,
      retries: 1,
      timeout: 240_000,
      use: { headless, ...session },
    },
    {
      name: 'live-judge',
      dependencies: ['oauth-setup'],
      testMatch: /live\/answers\.spec\.ts/,
      grep: /@live/,
      retries: 0,
      timeout: 300_000,
      use: { headless, ...session },
    },
  ],
})
