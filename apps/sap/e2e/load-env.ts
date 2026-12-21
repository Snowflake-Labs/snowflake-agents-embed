import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/sap')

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

/** Non-secret deploy keys read from `.env`, so the live specs also run against a long-lived install. */
const DEPLOY_KEYS = ['SAP_SID', 'SAP_CLIENT', 'SAP_EDGE_URL', 'SAP_BASE_URL', 'SAP_AUTH_MODE', 'SAP_JWT_AUDIENCE']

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
