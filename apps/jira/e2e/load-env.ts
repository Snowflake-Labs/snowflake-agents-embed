import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/jira')

/** Saved Atlassian session (apps/jira/e2e/save-session.sh). Gitignored, local only, never in CI. */
export const JIRA_AUTH_FILE = resolve(APP_DIR, 'e2e/.auth/jira.json')
export const SAVE_SESSION_HINT = 'rerun apps/jira/e2e/save-session.sh to sign in to Jira again'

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

/** Load `apps/jira/.env.test` only. Never overrides non-empty process.env. Never logs values. */
export function loadRepoEnv(): void {
  const preset = new Set(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== '').map(([k]) => k))
  for (const [key, val] of Object.entries(parseEnvFile(resolve(APP_DIR, '.env.test')))) if (!preset.has(key)) process.env[key] = val
}

loadRepoEnv()

const env = (k: string) => process.env[k]?.trim() || undefined

/** Why the live REST and bot tiers must skip right now (no browser session needed). */
export function liveRestSkipReason(): string | undefined {
  for (const k of ['JIRA_E2E_SITE', 'JIRA_USERNAME', 'JIRA_API_TOKEN']) if (!env(k)) return `${k} is not set (apps/jira/.env.test)`
  return undefined
}

/** Why the live Forge UI tiers must skip right now, or undefined when they can run. */
export function liveSkipReason(): string | undefined {
  if (!existsSync(JIRA_AUTH_FILE)) return `no saved Jira session at apps/jira/e2e/.auth/jira.json: ${SAVE_SESSION_HINT}`
  return liveRestSkipReason() ?? (env('JIRA_FORGE_APP_ARI') ? undefined : 'JIRA_FORGE_APP_ARI is not set (apps/jira/.env.test)')
}

/** Software specs run on JIRA_E2E_SITE (a sandbox); JSM specs on JIRA_E2E_JSM_SITE, falling back to JIRA_E2E_SITE. */
export type SiteScope = 'software' | 'jsm'

/** The configured host for `scope`, unvalidated; helpers/site.ts assertSafeSite is the guard. */
export function siteHost(scope: SiteScope = 'software'): string | undefined {
  const raw = (scope === 'jsm' && env('JIRA_E2E_JSM_SITE')) || env('JIRA_E2E_SITE')
  return raw?.replace(/^https:\/\//, '').replace(/\/$/, '')
}

/** Whether JSM specs have a site of their own (JIRA_E2E_JSM_SITE set). */
export const hasJsmSite = (): boolean => !!env('JIRA_E2E_JSM_SITE')

/** https://<site> for `scope`. */
export function siteUrl(scope: SiteScope = 'software'): string {
  const host = siteHost(scope)
  if (!host) throw new Error('JIRA_E2E_SITE must be set in apps/jira/.env.test')
  return `https://${host.replace(/\/.*$/, '')}`
}
