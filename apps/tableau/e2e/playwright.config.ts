import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { readTotpSecret } from './helpers/totp.js'
import { AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

const totp = readTotpSecret('tableau')
const hasAuth = existsSync(AUTH_FILE)

// Feature suite: cloud modes run in the real Tableau Cloud dashboard, local-pat runs the SPA on Vite
// against a loopback tableau-server with a fake window.tableau.
const localPat = process.env.E2E_TABLEAU_LOCAL === '1'
process.env.E2E_HOST = 'tableau'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'cloud')

const localPatServers = [
  {
    command: 'npm run dev -w packages/tableau-server',
    url: 'http://127.0.0.1:3000/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { TABLEAU_AUTH_MODE: 'local-pat', PORT: '3000', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
  },
  {
    command: 'npm run dev -w packages/tableau -- --host localhost --port 5174',
    url: 'http://localhost:5174/',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { VITE_AUTH_MODE: 'local-pat', VITE_TABLEAU_AUTH_MODE: 'local-pat', ALLOW_LOCAL_PAT_BUILD: '1', VITE_SNOWFLAKE_PAT: process.env.SNOWFLAKE_PAT ?? '' },
  },
]

export default defineConfig({
  testDir: '.',
  // One Cloud site and user for every test: run serially.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/artifacts',
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: 'results/html', open: 'never' }], ['junit', { outputFile: 'results/junit.xml' }], ['../../../e2e/shared/scorecard-reporter.ts']]
    : [['list'], ['html', { outputFolder: 'results/html', open: 'never' }], ['../../../e2e/shared/scorecard-reporter.ts']],
  use: {
    ignoreHTTPSErrors: true,
    viewport: { width: 1400, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: localPat ? localPatServers : undefined,
  projects: [
    // T1: real build, fake Tableau, mocked API. No creds; runs on every PR.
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
    {
      name: 'setup',
      testMatch: /(?:^|\/)auth\.setup\.ts$/,
      timeout: 300_000,
      use: {
        headless: hasAuth || Boolean(totp),
        ...(hasAuth ? { storageState: AUTH_FILE } : {}),
      },
    },
    {
      name: 'oauth-setup',
      dependencies: ['setup'],
      testMatch: /(?:^|\/)oauth\.setup\.ts$/,
      timeout: 240_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'auth',
      dependencies: ['setup'],
      testMatch: /auth\/.*\.spec\.ts/,
      retries: 1,
      timeout: 240_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'cloud',
      dependencies: ['oauth-setup'],
      testMatch: /tableau-cloud\.spec\.ts/,
      timeout: 180_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'mocked',
      dependencies: ['oauth-setup'],
      testMatch: /(writeback-.*|context)\.spec\.ts/,
      retries: 1,
      timeout: 180_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'chat-cloud',
      dependencies: ['oauth-setup'],
      testMatch: /chat-cloud\.spec\.ts/,
      retries: 1,
      timeout: 180_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
        acceptDownloads: true,
      },
    },
    // Shared feature suite (F1-F10) in the real dashboard. Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      dependencies: ['oauth-setup'],
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
        acceptDownloads: true,
      },
    },
    // Same suite against local-pat (E2E_TABLEAU_LOCAL=1 starts tableau-server and Vite). No Tableau login.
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
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'history',
      dependencies: ['oauth-setup'],
      testMatch: /e2e\/history\.spec\.ts$/,
      retries: 1,
      timeout: 300_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    // Self-hosted Node edge: run with E2E_AUTH_MODE=node (overlay .env.e2e.node sets TABLEAU_EDGE_URL).
    {
      name: 'node-edge',
      dependencies: ['oauth-setup'],
      testMatch: /(auth\/(common|edge-security)|tableau-cloud)\.spec\.ts/,
      retries: 1,
      timeout: 240_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
    {
      name: 'live-judge',
      dependencies: ['oauth-setup'],
      testMatch: /live\/answers\.spec\.ts/,
      grep: /@live/,
      retries: 0,
      timeout: 300_000,
      use: {
        storageState: AUTH_FILE,
        headless: process.env.PLAYWRIGHT_HEADED !== '1',
      },
    },
  ],
})
