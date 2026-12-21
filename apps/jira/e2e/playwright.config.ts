import { existsSync } from 'node:fs'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { JIRA_AUTH_FILE, loadRepoEnv } from './load-env.js'

loadRepoEnv()

const localPat = process.env.E2E_JIRA_LOCAL === '1'
process.env.E2E_HOST = 'jira'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'worker')

// A missing saved session must not break project setup: the live specs skip with the fix instead.
const session = existsSync(JIRA_AUTH_FILE) ? { storageState: JIRA_AUTH_FILE } : {}
const headless = process.env.PLAYWRIGHT_HEADED !== '1'

const localPatServers: NonNullable<PlaywrightTestConfig['webServer']> & unknown[] = [
  {
    command: 'npm run dev -w packages/jira-server',
    url: 'http://127.0.0.1:3019/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { JIRA_AUTH_MODE: 'local-pat', PORT: '3019', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
  },
  {
    command: 'npm run dev -w packages/jira -- --host localhost --port 5179',
    url: 'http://localhost:5179/',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: { JIRA_DEV_SERVER_URL: 'http://127.0.0.1:3019', VITE_JIRA_AUTH_MODE: 'local-pat', VITE_ALLOW_FAKE_FORGE: '1' },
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
    // T1: real build, fake @forge/bridge, mocked API. No creds; runs on every PR.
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
    // T1: the real Node edge process in front of a stub SPCS upstream, a loopback Forge JWKS and a stub Jira REST. API only.
    { name: 'edge-local', testMatch: /edge-local\/.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 10_000 } },
    // Checks the saved Atlassian session (save-session.sh). Live projects skip with the reason when a key or the
    // session is missing, unless JIRA_E2E_REQUIRE=1 (the live workflows), which fails instead.
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/, timeout: 120_000, use: { headless, ...session } },
    // Shared F1-F10 in the real issue panel. Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      dependencies: ['setup'],
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless, acceptDownloads: true, ...session },
    },
    // Same suite against local-pat (E2E_JIRA_LOCAL=1 starts jira-server and Vite with the fake Forge). No Jira login.
    {
      name: 'features-local-pat',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless: true, acceptDownloads: true, viewport: { width: 520, height: 820 } },
    },
    // Live REST: the server's Jira client against the sandbox site. Basic auth, no browser, no Snowflake.
    { name: 'live-rest', testMatch: /live\/jira-rest\.spec\.ts/, grep: /@live/, retries: 0, timeout: 300_000 },
    // Live comment bot: REST comments on the sandbox, answered by the deployed trigger, edge and SPCS server.
    { name: 'live-bot', testMatch: /live\/bot\.spec\.ts/, grep: /@live/, retries: 0, timeout: 600_000 },
    // Live Forge UI: the deployed app on the sandbox (panel, gadget) and the JSM site (portal), with the saved session.
    {
      name: 'live-ui',
      dependencies: ['setup'],
      testMatch: /live\/(panel|gadget|portal)\.spec\.ts/,
      grep: /@live/,
      retries: 1,
      timeout: 300_000,
      use: { headless, ...session },
    },
  ],
})
