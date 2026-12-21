export type AuthMode = 'entra-sso' | 'gateway' | 'shared-secret'

export interface ProvidedSession {
  edgeSession: string
  expiresIn: number
  userName?: string
}

export interface VisualConfig {
  edgeUrl: string
  authMode: AuthMode
  sharedSecret: string
  /** Embedded (app-owns-data) seam: a host that wraps the bundle supplies the edge session itself. */
  tokenProvider?: () => Promise<ProvidedSession>
}

// Stamped into the bundle by scripts/package-pbiviz.mjs; unreplaced placeholders read as unset.
const BUILT_IN = {
  edgeUrl: '__POWERBI_EDGE_URL__',
  authMode: '__POWERBI_AUTH_MODE__',
  sharedSecret: '__POWERBI_SHARED_SECRET__',
}

function stamped(value: string): string {
  return /^__POWERBI_[A-Z_]+__$/.test(value) ? '' : value
}

function parseMode(v: string): AuthMode {
  return v === 'shared-secret' || v === 'gateway' ? v : 'entra-sso'
}

function fromBuiltIn(): VisualConfig {
  return {
    edgeUrl: stamped(BUILT_IN.edgeUrl).replace(/\/+$/, ''),
    authMode: parseMode(stamped(BUILT_IN.authMode)),
    sharedSecret: stamped(BUILT_IN.sharedSecret),
  }
}

let current: VisualConfig = fromBuiltIn()

export function getConfig(): VisualConfig {
  return current
}

export function setConfig(next: Partial<VisualConfig>): void {
  current = { ...current, ...next, edgeUrl: (next.edgeUrl ?? current.edgeUrl).replace(/\/+$/, '') }
}

export function resetConfig(): void {
  current = fromBuiltIn()
}
