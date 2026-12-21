import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const STATE_DIR = resolve(process.cwd(), 'apps/powerbi/e2e/.state')
export const EMBED_FILE = resolve(STATE_DIR, 'embed.json')

export const HARNESS_ORIGIN = 'https://harness.e2e.test'

/** Edge URL the visual was packaged with (POWERBI_EDGE_URL). Mocked specs intercept it. */
export const EDGE_ORIGIN = (process.env.POWERBI_EDGE_URL ?? 'https://powerbi-edge.e2e.test').replace(/\/$/, '')

/** Signed-in Power BI user storage state (docs capture only). */
export const USER_STATE_FILE = resolve(STATE_DIR, 'pbi-user.json')

/** Load `apps/powerbi/.env.test` then repo-root `.env`, never overriding non-empty process.env. Never logs values. */
export function loadRepoEnv(): void {
  for (const file of ['apps/powerbi/.env.test', '.env']) loadEnvFile(resolve(process.cwd(), file))
}

export function loadEnvFile(path: string): void {
  let text = ''
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    const i = line.indexOf('=')
    const key = line.slice(0, i).trim()
    const val = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
    if (!process.env[key]) process.env[key] = val
  }
}

export function requireEnv(...keys: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const missing: string[] = []
  for (const k of keys) {
    const v = process.env[k]
    if (v) out[k] = v
    else missing.push(k)
  }
  if (missing.length) throw new Error(`Missing required env: ${missing.join(', ')}`)
  return out
}

export const EMBED_SKIP_REASON =
  'Embedded (app-owns-data) private-visual rendering is not tested or supported. Set E2E_RUN_EMBED=1 to run these specs.'
export const embedTestsEnabled = (): boolean => process.env.E2E_RUN_EMBED === '1'
