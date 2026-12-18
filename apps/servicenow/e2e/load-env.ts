import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/servicenow')

function parseEnvFile(path: string): Record<string, string> {
  let text = ''
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return {}
  }
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    const i = line.indexOf('=')
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  return out
}

/** Non-secret deploy keys read from `.env`, so the live specs also run against a long-lived install (no overlay). */
const DEPLOY_KEYS = ['SERVICENOW_SCOPE', 'SERVICENOW_EDGE_URL', 'SERVICENOW_INSTANCE_URL', 'SERVICENOW_AUTH_MODE', 'SERVICENOW_JWT_AUDIENCE']

/**
 * Load the deploy keys from `.env`, then `.env.test`, then `.env.e2e.$E2E_OVERLAY` (default `$E2E_AUTH_MODE`);
 * later files win. Never overrides non-empty process.env. Never logs values.
 */
export function loadRepoEnv(): void {
  const preset = new Set(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== '').map(([k]) => k))
  const apply = (parsed: Record<string, string>) => {
    for (const [key, val] of Object.entries(parsed)) if (!preset.has(key)) process.env[key] = val
  }
  const deploy = parseEnvFile(resolve(APP_DIR, '.env'))
  apply(Object.fromEntries(DEPLOY_KEYS.filter((k) => deploy[k]).map((k) => [k, deploy[k]])))
  apply(parseEnvFile(resolve(APP_DIR, '.env.test')))
  const overlay = process.env.E2E_OVERLAY?.trim() || process.env.E2E_AUTH_MODE?.trim()
  if (overlay) apply(parseEnvFile(resolve(APP_DIR, `.env.e2e.${overlay}`)))
}

loadRepoEnv()

export type SnUser = 'agent' | 'employee' | 'noaccess'

/** Saved /login.do sessions, one per test user (auth.setup.ts). */
export const authFile = (user: SnUser): string => resolve(APP_DIR, `e2e/.auth/${user}.json`)

function need(key: string): string {
  const v = process.env[key]?.trim()
  if (!v) throw new Error(`${key} must be set in apps/servicenow/.env.test or .env.e2e.<mode>`)
  return v
}

/** https://<instance>.service-now.com, no trailing slash. */
export const instanceUrl = (): string => need('SN_INSTANCE_URL').replace(/\/$/, '')
/** The rendered app scope, e.g. x_1234567_sfagents. */
export const scope = (): string => need('SERVICENOW_SCOPE')
/** The edge origin serving /embed/. */
export const edgeUrl = (): string => need('SERVICENOW_EDGE_URL').replace(/\/$/, '')
export const userCreds = (user: SnUser): { name: string; password: string } => {
  const key = { agent: 'SN_AGENT', employee: 'SN_EMPLOYEE', noaccess: 'SN_NOACCESS' }[user]
  return { name: need(`${key}_USER`), password: need(`${key}_PASSWORD`) }
}

/** The bridge UI page URL with page-author settings as query parameters. */
export function bridgeUrl(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v)
  return `${instanceUrl()}/${scope()}_chat.do?${q}`
}
