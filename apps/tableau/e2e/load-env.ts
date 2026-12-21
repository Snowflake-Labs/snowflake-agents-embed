import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readTotpSecret } from './helpers/totp.js'

const APP_DIR = resolve(process.cwd(), 'apps/tableau')

export const AUTH_FILE = resolve(APP_DIR, 'e2e/.auth/user.json')
export const OAUTH_SID_FILE = resolve(APP_DIR, 'e2e/.auth/oauth-sid.txt')
export const OAUTH_SID_KEY = 'agents-embed-tableau-oauth-sid'

export type E2EAuthMode = 'snowflake-oauth' | 'external-oauth' | 'keypair-service' | 'pat'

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

/** Load `.env.test`, then `.env.e2e.$E2E_OVERLAY` (default `$E2E_AUTH_MODE`) when set. Never overrides non-empty process.env. Never logs values. */
export function loadRepoEnv(): void {
  const preset = new Set(
    Object.entries(process.env).filter(([, v]) => v !== undefined && v !== '').map(([k]) => k),
  )
  const apply = (parsed: Record<string, string>) => {
    for (const [key, val] of Object.entries(parsed)) {
      if (preset.has(key)) continue
      process.env[key] = val
    }
  }
  apply(parseEnvFile(resolve(APP_DIR, '.env.test')))
  const mode = process.env.E2E_AUTH_MODE?.trim()
  // E2E_OVERLAY names a run-suffixed overlay (`keypair-service-t1`); E2E_AUTH_MODE stays the plain mode.
  const overlay = process.env.E2E_OVERLAY?.trim() || mode
  if (overlay) apply(parseEnvFile(resolve(APP_DIR, `.env.e2e.${overlay}`)))
}

loadRepoEnv()

/** Appended to every missing-credential error. The harness project needs no env files. */
export const ENV_HINT = existsSync(resolve(APP_DIR, '.env.test'))
  ? ''
  : ' (apps/tableau/.env.test is missing: run apps/tableau/scripts/sync-env.sh)'

export const WORKER_ORIGIN = (process.env.TABLEAU_EDGE_URL ?? 'https://tableau-edge.example.invalid').replace(/\/$/, '')

export function e2eAuthMode(): E2EAuthMode | undefined {
  let mode = process.env.E2E_AUTH_MODE?.trim()
  // `node` is a topology overlay (self-hosted Node edge); its auth mode comes from the overlay.
  if (mode === 'node') mode = process.env.TABLEAU_AUTH_MODE?.trim()
  if (mode === 'snowflake-oauth' || mode === 'external-oauth' || mode === 'keypair-service' || mode === 'pat') return mode
  return undefined
}

export function isOauthMode(mode = e2eAuthMode()): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export function cloudUrl(): string {
  const url = process.env.TABLEAU_CLOUD_URL?.trim()
  if (!url) throw new Error('TABLEAU_CLOUD_URL (dashboard URL) must be set in apps/tableau/.env.test or .env.e2e.<mode>' + ENV_HINT)
  return url
}

export function tableauCredentials(): { user: string; password: string; totpSecret?: string } {
  const user = process.env.TABLEAU_USERNAME?.trim()
  const password = process.env.TABLEAU_PASSWORD?.trim()
  const totpSecret = readTotpSecret('tableau')
  if (!user || !password) throw new Error('TABLEAU_USERNAME and TABLEAU_PASSWORD must be set in apps/tableau/.env.test' + ENV_HINT)
  return { user, password, ...(totpSecret ? { totpSecret } : {}) }
}

export function hasOauthIdpCredentials(mode = e2eAuthMode()): boolean {
  if (mode === 'snowflake-oauth') {
    return Boolean(process.env.TABLEAU_OAUTH_TEST_USER?.trim() && process.env.TABLEAU_OAUTH_TEST_PASSWORD?.trim())
  }
  if (mode === 'external-oauth') {
    return Boolean(process.env.ENTRA_TEST_USERNAME?.trim() && process.env.ENTRA_TEST_PASSWORD?.trim())
  }
  return true
}

export function snowflakeOauthCredentials(): { user: string; password: string } {
  const user = process.env.TABLEAU_OAUTH_TEST_USER?.trim()
  const password = process.env.TABLEAU_OAUTH_TEST_PASSWORD?.trim()
  if (!user || !password) throw new Error('TABLEAU_OAUTH_TEST_USER and TABLEAU_OAUTH_TEST_PASSWORD must be set' + ENV_HINT)
  return { user, password }
}

export function entraCredentials(): { user: string; password: string; totpSecret?: string } {
  const user = process.env.ENTRA_TEST_USERNAME?.trim()
  const password = process.env.ENTRA_TEST_PASSWORD?.trim()
  const totpSecret = readTotpSecret('entra')
  if (!user || !password) throw new Error('ENTRA_TEST_USERNAME and ENTRA_TEST_PASSWORD must be set' + ENV_HINT)
  return { user, password, ...(totpSecret ? { totpSecret } : {}) }
}

export function readOauthSid(): string | undefined {
  if (!existsSync(OAUTH_SID_FILE)) return undefined
  const sid = readFileSync(OAUTH_SID_FILE, 'utf8').trim()
  return sid || undefined
}
