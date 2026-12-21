import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type TotpKind = 'tableau' | 'entra' | 'snowflake'

const ENV_KEY: Record<TotpKind, string> = {
  tableau: 'TABLEAU_TOTP_SECRET',
  entra: 'ENTRA_TEST_TOTP_SECRET',
  snowflake: 'TABLEAU_OAUTH_TEST_TOTP_SECRET',
}

/** Env first, then the macOS Keychain item `snowflake-agents-embed-tableau-<kind>-totp`, then a 0600 file. Never logs the value. */
export function readTotpSecret(kind: TotpKind): string | undefined {
  const fromEnv = process.env[ENV_KEY[kind]]?.trim()
  if (fromEnv) return fromEnv
  const service = `snowflake-agents-embed-tableau-${kind}-totp`
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (out) return out
    } catch {
      /* not in the keychain */
    }
  }
  const file = join(homedir(), '.config', 'snowflake-agents-embed', `tableau-${kind}-totp-secret`)
  try {
    if (statSync(file).mode & 0o077) throw new Error(`${file} must be chmod 600`)
    return readFileSync(file, 'utf8').trim() || undefined
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
  return undefined
}
