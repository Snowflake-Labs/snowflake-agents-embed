import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/slack')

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

/** Load `.env.test`, then `.env.e2e.$E2E_OVERLAY` (default `$E2E_AUTH_MODE`). Never overrides non-empty process.env. Never logs values. */
export function loadRepoEnv(): void {
  const preset = new Set(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== '').map(([k]) => k))
  const apply = (parsed: Record<string, string>) => {
    for (const [key, val] of Object.entries(parsed)) if (!preset.has(key)) process.env[key] = val
  }
  apply(parseEnvFile(resolve(APP_DIR, '.env.test')))
  const overlay = process.env.E2E_OVERLAY?.trim() || process.env.E2E_AUTH_MODE?.trim()
  if (overlay) apply(parseEnvFile(resolve(APP_DIR, `.env.e2e.${overlay}`)))
}

loadRepoEnv()

const need = (key: string, why: string): string => {
  const v = process.env[key]?.trim()
  if (!v) throw new Error(`${key} (${why}) must be set in apps/slack/.env.test or .env.e2e.<mode>`)
  return v
}

/** The deployed edge that serves the SPA (bare https origin). */
export const edgeUrl = () => need('EDGE_PUBLIC_URL', 'the deployed Slack edge origin').replace(/\/+$/, '')
/** The workspace and the signed-in test user the SPA session names. The user must have linked once. */
export const e2eIdentity = () => ({ t: need('SLACK_TEAM_ID', 'the dev workspace'), u: need('SLACK_E2E_USER_ID', 'the test user') })
/** The edge's session secret, used to mint a one-time sign-in code. */
export const edgeSessionSecret = () => need('EDGE_SESSION_SECRET', 'the edge session secret')
/** A channel the bot is in, for the bot-surface specs. */
export const e2eChannel = () => need('SLACK_E2E_CHANNEL_ID', 'a channel the app is a member of')

export const SLACK_AUTH_FILE = resolve(APP_DIR, 'e2e/.auth/user.json')
