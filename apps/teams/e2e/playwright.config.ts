import { defineConfig } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()

const root = '../../..'
const teamsMode = process.env.E2E_TEAMS_MODE
process.env.E2E_HOST = 'teams'
process.env.E2E_MODE = teamsMode ?? 'worker'
const env = (k: string, d = '') => process.env[k] ?? d

const h0Server = {
  command: 'npm run dev -w packages/tab -- --host localhost --port 5173',
  url: 'http://localhost:5173/',
  reuseExistingServer: true,
  timeout: 120_000,
  cwd: root,
  env: { VITE_AUTH_MODE: 'local-pat', ALLOW_LOCAL_PAT_BUILD: '1', VITE_SNOWFLAKE_PAT: 'h0' },
}

const localServer = (authMode: 'local-pat' | 'local-oauth') => ({
  command: 'npm run dev -w packages/server',
  url: 'http://127.0.0.1:3000/healthz',
  reuseExistingServer: false,
  timeout: 120_000,
  cwd: root,
  env: { TEAMS_AUTH_MODE: authMode, PORT: '3000', HOST: '127.0.0.1', ALLOW_INSECURE_AUTH_MODE: '1', NODE_ENV: 'development' },
})

// The Node edge serves the tab dist at its own origin, so the tab's origin is always allowed.
const nodeEdge = (spcsBase: string, spcsPat: string) => ({
  command: 'npm start -w packages/teams-edge',
  url: 'http://localhost:8080/healthz',
  reuseExistingServer: false,
  timeout: 120_000,
  cwd: root,
  env: {
    PORT: '8080',
    HOST: '127.0.0.1',
    PUBLIC_ORIGIN: 'http://localhost:8080',
    SPCS_BASE: spcsBase,
    SPCS_PAT: spcsPat,
    EDGE_SESSION_SECRET: env('EDGE_SESSION_SECRET'),
    BOT_APP_ID: env('BOT_APP_ID'),
    BOT_LINK_SECRET: env('BOT_LINK_SECRET'),
    DATA_DIR: env('E2E_EDGE_DATA_DIR', '/tmp/e2e-teams-edge'),
    TAB_DIST_ROOT: 'packages/tab/dist',
  },
})

function webServers() {
  if (process.env.E2E_H0) return h0Server
  switch (teamsMode) {
    case 'local-pat':
      return [
        localServer('local-pat'),
        { ...h0Server, env: { ...h0Server.env, VITE_SNOWFLAKE_PAT: env('SNOWFLAKE_PAT'), VITE_SPCS_BASE: '' }, reuseExistingServer: false },
      ]
    case 'local-oauth':
      return [localServer('local-oauth'), nodeEdge('http://127.0.0.1:3000', 'e2e-unused')]
    case 'node-edge':
      return nodeEdge(env('SPCS_BASE'), env('SPCS_PAT'))
    default:
      return undefined
  }
}

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: 'results/artifacts',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'results/html', open: 'never' }],
    ['../../../e2e/shared/scorecard-reporter.ts'],
  ],
  use: {
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    // The fake Teams host is a public https origin that iframes a localhost tab; Chrome's local-network checks would block it.
    launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks'] },
  },
  webServer: webServers(),
  projects: [
    // No secrets: the fake Teams host boots the tab (local-pat build, token exchange mocked).
    { name: 'h0', testMatch: /h0-fake-host\.spec\.ts$/, timeout: 60_000 },
    { name: 'setup', testMatch: /auth\.setup\.ts$/, timeout: 240_000 },
    // Feature suite in the fake Teams host. Mode comes from E2E_TEAMS_MODE (worker, node-edge, local-pat, local-oauth).
    { name: 'teams-token', testMatch: /teams-token\.setup\.ts$/, dependencies: ['setup'], timeout: 240_000 },
    {
      name: 'features',
      testMatch: /features\.spec\.ts$/,
      dependencies: teamsMode === 'local-pat' ? [] : ['teams-token'],
      use: { acceptDownloads: true, viewport: { width: 1280, height: 900 } },
    },
    { name: 'tab', testMatch: /tab\.spec\.ts$/, dependencies: ['setup'] },
    { name: 'bot', testMatch: /bot\.spec\.ts$/, dependencies: ['setup'] },
    // API only, no browser and no Teams login: the edge's negative paths against the host under test.
    { name: 'edge', testMatch: /edge\.spec\.ts$/, timeout: 60_000, expect: { timeout: 10_000 } },
  ],
})
