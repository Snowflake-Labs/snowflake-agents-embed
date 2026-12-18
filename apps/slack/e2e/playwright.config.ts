import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { SLACK_AUTH_FILE, loadRepoEnv } from './load-env.js'
import { LOCAL_EDGE_SECRET, LOCAL_SHARED_SECRET, LOCAL_TEAM, SLACK_LOCAL_ORIGIN } from '../../../e2e/shared/hosts/slack.js'

loadRepoEnv()

const hasAuth = existsSync(SLACK_AUTH_FILE)
const localPat = process.env.E2E_SLACK_LOCAL === '1'
process.env.E2E_HOST = 'slack'
process.env.E2E_MODE = localPat ? 'local-pat' : (process.env.E2E_AUTH_MODE ?? 'worker')

// local-pat: slack-server on loopback behind the real Node edge, which serves a fresh SPA build.
// The server uses SNOWFLAKE_* from .env.test; the bot token and signing secret are dummies (no Slack).
const localPatServers: NonNullable<PlaywrightTestConfig['webServer']> & unknown[] = [
  {
    command: 'npm run start -w packages/slack-server',
    url: 'http://127.0.0.1:3018/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: '../../..',
    env: {
      SLACK_AUTH_MODE: 'local-pat',
      SLACK_TRANSPORT: 'http',
      PORT: '3018',
      HOST: '127.0.0.1',
      ALLOW_INSECURE_AUTH_MODE: '1',
      NODE_ENV: 'development',
      SLACK_BOT_TOKEN: 'xoxb-e2e-local',
      SLACK_SIGNING_SECRET: 'e2e-local-signing-secret-000000000',
      SLACK_SHARED_SECRET: LOCAL_SHARED_SECRET,
      SLACK_TEAM_ID: LOCAL_TEAM,
      SLACK_STATE_TABLE: '',
    },
  },
  {
    command: 'npm run build -w packages/slack && npm run start -w packages/slack-edge',
    url: `${SLACK_LOCAL_ORIGIN}/healthz`,
    reuseExistingServer: false,
    timeout: 240_000,
    cwd: '../../..',
    env: {
      ALLOW_LOCAL_PAT_BUILD: '1',
      SLACK_AUTH_MODE: 'local-pat',
      PUBLIC_ORIGIN: SLACK_LOCAL_ORIGIN,
      PORT: new URL(SLACK_LOCAL_ORIGIN).port,
      HOST: '127.0.0.1',
      SPCS_BASE: 'http://127.0.0.1:3018',
      SPCS_PAT: 'e2e-local-unused-pat',
      EDGE_SESSION_SECRET: LOCAL_EDGE_SECRET,
      SLACK_SHARED_SECRET: LOCAL_SHARED_SECRET,
      SLACK_SIGNING_SECRET: 'e2e-local-signing-secret-000000000',
      SLACK_TEAM_ID: LOCAL_TEAM,
      // npm -w runs in the package dir, so pass absolute paths.
      SLACK_DIST_ROOT: resolve(process.cwd(), 'packages/slack/dist'),
      DATA_DIR: mkdtempSync(join(tmpdir(), 'slack-e2e-edge-')),
    },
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
    // T1: the real Node edge in front of a stub SPCS upstream. No creds; runs on every PR.
    { name: 'edge-local', testMatch: /edge-local\/.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 10_000 } },
    // Saves an app.slack.com session for the bot-surface specs.
    { name: 'setup', testMatch: /(?:^|\/)auth\.setup\.ts$/, timeout: 300_000, use: { headless: process.env.PLAYWRIGHT_HEADED !== '1' } },
    // Shared F1-F10 in the deployed SPA (EDGE_PUBLIC_URL). Needs the per-run agent's capabilities.json.
    {
      name: 'features',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless: process.env.PLAYWRIGHT_HEADED !== '1', acceptDownloads: true },
    },
    // Same suite against local-pat (E2E_SLACK_LOCAL=1 starts slack-server and the Node edge). No Slack login.
    {
      name: 'features-local-pat',
      testMatch: /features\.spec\.ts$/,
      retries: process.env.CI ? 1 : 0,
      timeout: 180_000,
      use: { headless: true, acceptDownloads: true },
    },
    // The bot in app.slack.com: DM answer, sign-in, /snowflake, assistant pane, write-back.
    {
      name: 'bot',
      dependencies: ['setup'],
      testMatch: /bot\.spec\.ts$/,
      retries: 1,
      timeout: 300_000,
      use: { storageState: hasAuth ? SLACK_AUTH_FILE : undefined, headless: process.env.PLAYWRIGHT_HEADED !== '1' },
    },
  ],
})
