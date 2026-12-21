import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_DIR = resolve(process.cwd(), 'apps/teams')

export const AUTH_FILE = resolve(APP_DIR, 'e2e/.auth/user.json')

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

/** Load `.env.e2e.$E2E_RUN` when set, else `.env`. Never overrides non-empty process.env. Never logs values. */
export function loadRepoEnv(): void {
  const run = process.env.E2E_RUN
  const file = run ? `.env.e2e.${run}` : '.env'
  for (const [k, v] of Object.entries(parseEnvFile(resolve(APP_DIR, file)))) {
    if (!process.env[k] && v) process.env[k] = v
  }
}

export function edgeHost(): string {
  const h = (process.env.TAB_BASE_HOST ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!h) throw new Error('TAB_BASE_HOST is not set (set E2E_RUN to load apps/teams/.env.e2e.<run>)')
  return h
}
