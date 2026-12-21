import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/sigma')

/** Saved Sigma SSO session (apps/sigma/e2e/save-session.sh). Gitignored, local only, never in CI. */
export const AUTH_FILE = resolve(APP_DIR, 'e2e/.auth/sigma.json')
export const OAUTH_SID_FILE = resolve(APP_DIR, 'e2e/.auth/oauth-sid.txt')
export const OAUTH_SID_KEY = 'agents-embed-sigma-oauth-sid'
export const SAVE_SESSION_HINT = 'rerun apps/sigma/e2e/save-session.sh to sign in to Sigma again'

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

/** Appended to every missing-config error. The harness project needs no env files. */
export const ENV_HINT = existsSync(resolve(APP_DIR, '.env.test'))
  ? ''
  : ' (apps/sigma/.env.test is missing: run apps/sigma/scripts/sync-env.sh)'

// An empty SIGMA_EDGE_URL in .env.test counts as unset; the deploy scripts keep the real one in apps/sigma/.env, so read
// that one key from there before falling back to the placeholder.
export const WORKER_ORIGIN = (
  process.env.SIGMA_EDGE_URL?.trim() ||
  parseEnvFile(resolve(APP_DIR, '.env')).SIGMA_EDGE_URL?.trim() ||
  'https://sigma-edge.example.invalid'
).replace(/\/$/, '')

export function e2eAuthMode(): E2EAuthMode | undefined {
  let mode = process.env.E2E_AUTH_MODE?.trim()
  // `node` is a topology overlay (self-hosted Node edge); its auth mode comes from the overlay.
  if (mode === 'node') mode = process.env.SIGMA_AUTH_MODE?.trim()
  if (mode === 'snowflake-oauth' || mode === 'external-oauth' || mode === 'keypair-service' || mode === 'pat') return mode
  return undefined
}

export function isOauthMode(mode = e2eAuthMode()): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

/** The persistent, hand-built test workbook that hosts the plugin (SIGMA_WORKBOOK_URL). */
export function workbookUrl(): string {
  const url = process.env.SIGMA_WORKBOOK_URL?.trim()
  if (!url) throw new Error('SIGMA_WORKBOOK_URL (test workbook URL) must be set in apps/sigma/.env.test or .env.e2e.<mode>' + ENV_HINT)
  return url
}

export function sigmaOrigin(): string {
  const base = process.env.SIGMA_ORG_URL?.trim() || process.env.SIGMA_WORKBOOK_URL?.trim() || 'https://app.sigmacomputing.com'
  try {
    return new URL(base).origin
  } catch {
    return 'https://app.sigmacomputing.com'
  }
}

/**
 * The test workbook's range controls besides `Region` (text list): a date range and a number range.
 * Override with SIGMA_E2E_DATE_CONTROL / SIGMA_E2E_NUMBER_CONTROL when your workbook names them differently.
 */
export function testControls(): { date: string; number: string } {
  return {
    date: process.env.SIGMA_E2E_DATE_CONTROL?.trim() || 'Order-Date',
    number: process.env.SIGMA_E2E_NUMBER_CONTROL?.trim() || 'Sales-Amount',
  }
}

/** Why live specs must skip right now, or undefined when a saved Sigma session exists. */
export function liveSkipReason(): string | undefined {
  if (!existsSync(AUTH_FILE)) return `no saved Sigma session at apps/sigma/e2e/.auth/sigma.json: ${SAVE_SESSION_HINT}`
  if (!process.env.SIGMA_WORKBOOK_URL?.trim()) return 'SIGMA_WORKBOOK_URL is not set (apps/sigma/.env.test)'
  return undefined
}

export function readOauthSid(): string | undefined {
  if (!existsSync(OAUTH_SID_FILE)) return undefined
  const sid = readFileSync(OAUTH_SID_FILE, 'utf8').trim()
  return sid || undefined
}
