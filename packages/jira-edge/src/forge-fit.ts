// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Verifies the Forge Invocation Token (FIT) that Forge attaches to invokeRemote calls and remote trigger
// deliveries. It is the only signed statement of who the Jira user is and which installation they are
// in; view.getContext() in the iframe is unsigned and never used for identity.
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose'

export const FORGE_FIT_ISSUER = 'forge/invocation-token'
export const FORGE_JWKS_URL = 'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json'
const API_HOST = 'api.atlassian.com'
const CLOCK_TOLERANCE_S = 30
// FITs live about 25 s; a long-lived one did not come from Forge.
const MAX_TTL_S = 300
const APP_ARI_RE = /^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/
const INSTALLATION_PREFIX = 'ari:cloud:ecosystem::installation/'

export interface JiraFitEnv {
  /** Full app ARI (ari:cloud:ecosystem::app/<uuid>); a bare UUID never matches `aud`. */
  JIRA_FORGE_APP_ARI?: string
  /** Comma-separated app.installationId values; empty refuses every token. */
  JIRA_ALLOWED_INSTALLATIONS?: string
  /** Comma-separated app.environment.type values; default PRODUCTION. */
  JIRA_FORGE_ENVIRONMENTS?: string
  /** e2e only: a loopback JWKS standing in for Forge, honoured only with JIRA_ALLOW_TEST_FIT_ISSUER=1. */
  JIRA_FIT_JWKS_URL?: string
  JIRA_ALLOW_TEST_FIT_ISSUER?: string
}

export interface FitSettings {
  appAri: string
  installations: ReadonlySet<string>
  environments: ReadonlySet<string>
  jwksUrl: URL
  /** Test issuer: API base URLs may be loopback too. */
  testIssuer: boolean
}

export interface ForgeInvocation {
  /** The Jira user, set on UI module calls; absent on app-initiated trigger deliveries. */
  accountId?: string
  installationId: string
  environment: string
  /** Where the x-forge-oauth-* tokens may be spent. */
  apiBaseUrl: string
  jti: string
  /** The module that invoked the remote (app.module.key, else context.moduleKey), as Forge signed it. */
  moduleKey?: string
}

export type FitFailure = 'invalid' | 'forbidden' | 'unavailable' | 'replayed'
export type FitVerdict = { ok: true; invocation: ForgeInvocation } | { ok: false; reason: FitFailure }

function list(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
}

function isLoopback(u: URL): boolean {
  return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]'
}

/** The verifier settings, or null when they are incomplete or unsafe (the caller answers 503). */
export function fitSettings(env: JiraFitEnv): FitSettings | null {
  const appAri = env.JIRA_FORGE_APP_ARI?.trim() ?? ''
  // `forge install list` prints the bare installation UUID; the token carries the full ARI. Either form allows both.
  const installations = new Set(list(env.JIRA_ALLOWED_INSTALLATIONS).flatMap((id) => {
    const uuid = id.replace(INSTALLATION_PREFIX, '')
    return [uuid, `${INSTALLATION_PREFIX}${uuid}`]
  }))
  const environments = new Set(list(env.JIRA_FORGE_ENVIRONMENTS ?? 'PRODUCTION').map((e) => e.toUpperCase()))
  if (!APP_ARI_RE.test(appAri) || installations.size === 0 || environments.size === 0) return null

  const override = env.JIRA_FIT_JWKS_URL?.trim()
  if (!override) return { appAri, installations, environments, jwksUrl: new URL(FORGE_JWKS_URL), testIssuer: false }
  if (env.JIRA_ALLOW_TEST_FIT_ISSUER !== '1') return null
  let url: URL
  try {
    url = new URL(override)
  } catch {
    return null
  }
  return isLoopback(url) ? { appAri, installations, environments, jwksUrl: url, testIssuer: true } : null
}

function validApiBase(raw: unknown, testIssuer: boolean): raw is string {
  if (typeof raw !== 'string') return false
  try {
    const u = new URL(raw)
    if (testIssuer && isLoopback(u)) return true
    return u.protocol === 'https:' && u.hostname === API_HOST && !u.username && !u.password
  } catch {
    return false
  }
}

const jwksSets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function jwksFor(url: URL): ReturnType<typeof createRemoteJWKSet> {
  let set = jwksSets.get(url.href)
  if (!set) {
    set = createRemoteJWKSet(url, { timeoutDuration: 5000, cooldownDuration: 30_000, cacheMaxAge: 600_000 })
    jwksSets.set(url.href, set)
  }
  return set
}

// Best effort: per process / per isolate, bounded, so a replay on another instance is not caught.
const REPLAY_MAX = 10_000
const seen = new Map<string, number>()

function replayed(jti: string, exp: number, nowS: number): boolean {
  const until = seen.get(jti)
  if (until !== undefined && until > nowS) return true
  seen.delete(jti)
  seen.set(jti, exp)
  while (seen.size > REPLAY_MAX) seen.delete(seen.keys().next().value as string)
  return false
}

export function resetFitCachesForTest(): void {
  jwksSets.clear()
  seen.clear()
}

function isOutage(err: unknown): boolean {
  if (err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid) return true
  return !(err instanceof errors.JOSEError) || err.constructor === errors.JOSEError
}

interface FitApp {
  installationId?: unknown
  apiBaseUrl?: unknown
  environment?: { type?: unknown }
  module?: { key?: unknown }
}

/** The signed module key: app.module.key, falling back to context.moduleKey. */
function moduleKeyOf(payload: JWTPayload, app: FitApp): string | undefined {
  const fromApp = app.module?.key
  if (typeof fromApp === 'string' && fromApp) return fromApp
  const ctx = payload.context
  const fromCtx = ctx && typeof ctx === 'object' ? (ctx as { moduleKey?: unknown }).moduleKey : undefined
  return typeof fromCtx === 'string' && fromCtx ? fromCtx : undefined
}

export interface VerifyFitOptions {
  /** Refuse a second use of the same jti. Off for trigger deliveries, which dedupe on the event id instead. */
  replayCheck?: boolean
  nowMs?: number
}

export async function verifyForgeFit(token: string, settings: FitSettings, opts: VerifyFitOptions = {}): Promise<FitVerdict> {
  const nowMs = opts.nowMs ?? Date.now()
  if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return { ok: false, reason: 'invalid' }
  let payload: JWTPayload
  try {
    payload = (
      await jwtVerify(token, jwksFor(settings.jwksUrl), {
        algorithms: ['RS256'],
        issuer: FORGE_FIT_ISSUER,
        audience: settings.appAri,
        clockTolerance: CLOCK_TOLERANCE_S,
        currentDate: new Date(nowMs),
        requiredClaims: ['exp', 'iat', 'jti'],
      })
    ).payload
  } catch (err) {
    return { ok: false, reason: isOutage(err) ? 'unavailable' : 'invalid' }
  }

  const { exp, iat, jti } = payload as { exp: number; iat: number; jti: unknown }
  if (typeof jti !== 'string' || !jti || exp - iat > MAX_TTL_S) return { ok: false, reason: 'invalid' }
  const app = (payload.app ?? {}) as FitApp
  const environment = typeof app.environment?.type === 'string' ? app.environment.type.toUpperCase() : ''
  if (typeof app.installationId !== 'string' || !validApiBase(app.apiBaseUrl, settings.testIssuer)) {
    return { ok: false, reason: 'invalid' }
  }
  if (!settings.installations.has(app.installationId) || !settings.environments.has(environment)) {
    return { ok: false, reason: 'forbidden' }
  }
  if (payload.principal !== undefined && (typeof payload.principal !== 'string' || !payload.principal)) {
    return { ok: false, reason: 'invalid' }
  }
  const principal = payload.principal as string | undefined
  if (opts.replayCheck && replayed(jti, exp, nowMs / 1000)) return { ok: false, reason: 'replayed' }
  const moduleKey = moduleKeyOf(payload, app)
  return {
    ok: true,
    invocation: {
      accountId: principal,
      installationId: app.installationId,
      environment,
      apiBaseUrl: app.apiBaseUrl,
      jti,
      ...(moduleKey ? { moduleKey } : {}),
    },
  }
}
