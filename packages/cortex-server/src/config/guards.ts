// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

// Boot-time guards every host server shares. Each host names its own auth-mode variable
// (`label`) and decides which of its modes are insecure; the rules and messages live here.

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

/** ALLOW_INSECURE_AUTH_MODE=1: the single override for both insecure-mode guards. */
export function insecureOverride(env: NodeJS.ProcessEnv): boolean {
  return env.ALLOW_INSECURE_AUTH_MODE === '1'
}

export interface InsecureModeGuard {
  /** The env var that selected the mode, e.g. TEAMS_AUTH_MODE. */
  label: string
  mode: string
  /** True when `mode` uses a shared credential or skips user auth. */
  insecure: boolean
  env: NodeJS.ProcessEnv
}

/** An insecure mode may not boot with NODE_ENV=production unless explicitly overridden. */
export function assertNotInsecureInProduction(g: InsecureModeGuard & { productionHint: string }): void {
  if (g.insecure && g.env.NODE_ENV === 'production' && !insecureOverride(g.env)) {
    throw new Error(
      `${g.label} "${g.mode}" is not allowed when NODE_ENV=production. Use ${g.productionHint}, ` +
        'or set ALLOW_INSECURE_AUTH_MODE=1 for a throwaway local container.',
    )
  }
}

/** Resolves HOST (or `defaultHost`) and refuses a non-loopback bind for an insecure mode. */
export function resolveBindHost(g: InsecureModeGuard & { defaultHost: string }): string {
  const host = g.env.HOST || g.defaultHost
  if (g.insecure && !isLoopbackHost(host) && !insecureOverride(g.env)) {
    throw new Error(
      `${g.label} "${g.mode}" cannot bind ${host}; use 127.0.0.1 or set ALLOW_INSECURE_AUTH_MODE=1.`,
    )
  }
  return host
}

/** Comma-separated list, trimmed, empties dropped. */
export function parseOriginList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Like parseOriginList, but every entry must be a bare https origin. */
export function parseHttpsOrigins(raw: string | undefined, label: string): string[] {
  return parseOriginList(raw).map((s) => {
    let u: URL
    try { u = new URL(s) } catch { throw new Error(`${label} entry "${s}" is not a valid URL.`) }
    if (u.protocol !== 'https:' || u.origin !== s.replace(/\/$/, '')) {
      throw new Error(`${label} entry "${s}" must be a bare https origin (no path).`)
    }
    return u.origin
  })
}
