// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Gateway sign-in for private org-store visuals, which cannot use the Power BI AAD token API.
//
// The visual starts an Entra device-code flow through the edge (POST /session/start), opens the
// verification page with host.launchUrl, then polls (POST /session/poll). The edge requests the
// Snowflake scope directly, so Entra's own device_code is the only state: nothing is stored on
// the edge and the bundle carries no secret. The Snowflake token goes into an encrypted
// gateway session and never reaches the browser. The Entra app must allow public client flows.
import { BodyTooLargeError, MAX_TOKEN_BODY_BYTES, readJsonCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { createSlidingWindow } from '@snowflake-agents-embed/cortex-server/http/sliding-window'
import type { ExchangeEnv } from './exchange'
import { edgeSessionTtlS, signGatewaySession } from './session'

export interface GatewayExtras {
  /** Public-client Entra app for the device flow. Defaults to OBO_CLIENT_ID. */
  GATEWAY_CLIENT_ID?: string
  /** Set to 1 to enable /session/*; off by default. */
  POWERBI_GATEWAY?: string
}
export type GatewayEnv = GatewayExtras & Partial<ExchangeEnv>

export const startWindow = createSlidingWindow({ windowMs: 60_000, max: 10 })
export const pollWindow = createSlidingWindow({ windowMs: 60_000, max: 90 })

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const MAX_DEVICE_CODE = 4096

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

async function entra(env: GatewayEnv, path: string, form: Record<string, string>): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/oauth2/v2.0/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  })
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> }
}

function guard(env: GatewayEnv): { clientId: string } | Response {
  const clientId = env.GATEWAY_CLIENT_ID || env.OBO_CLIENT_ID
  if (env.POWERBI_GATEWAY !== '1') return json({ error: 'Not found' }, 404)
  if (!env.AZURE_TENANT_ID || !env.SNOWFLAKE_SCOPE || !env.EDGE_SESSION_SECRET || !clientId) {
    console.error('Gateway misconfigured')
    return json({ error: 'Edge misconfigured' }, 500)
  }
  return { clientId }
}

function claims(idToken: unknown): { tid: string; oid: string } {
  try {
    const part = String(idToken).split('.')[1] ?? ''
    const c = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))) as Record<string, unknown>
    return { tid: String(c.tid ?? ''), oid: String(c.oid ?? c.sub ?? '') }
  } catch {
    return { tid: '', oid: '' }
  }
}

async function start(request: Request, env: GatewayEnv, rt: EdgeRuntime): Promise<Response> {
  const g = guard(env)
  if (g instanceof Response) return g
  const take = startWindow.take(rt.clientIp(request) ?? 'unknown')
  if (!take.ok) return Response.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(take.retryAfterSec) } })
  const { status, data } = await entra(env, 'devicecode', { client_id: g.clientId, scope: `${env.SNOWFLAKE_SCOPE} openid profile` })
  if (status !== 200 || typeof data.device_code !== 'string') return json({ error: 'Sign-in could not start' }, 502)
  return json({
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: data.interval ?? 5,
  })
}

async function poll(request: Request, env: GatewayEnv, rt: EdgeRuntime): Promise<Response> {
  const g = guard(env)
  if (g instanceof Response) return g
  const take = pollWindow.take(rt.clientIp(request) ?? 'unknown')
  if (!take.ok) return Response.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(take.retryAfterSec) } })
  let body: { deviceCode?: unknown } | null
  try {
    body = (await readJsonCapped(request, MAX_TOKEN_BODY_BYTES)) as { deviceCode?: unknown } | null
  } catch (err) {
    if (err instanceof BodyTooLargeError) return json({ error: 'Payload too large' }, 413)
    throw err
  }
  const deviceCode = body?.deviceCode
  if (typeof deviceCode !== 'string' || !deviceCode || deviceCode.length > MAX_DEVICE_CODE) return json({ error: 'deviceCode required' }, 400)

  const { status, data } = await entra(env, 'token', { grant_type: DEVICE_GRANT, client_id: g.clientId, device_code: deviceCode })
  if (status !== 200) {
    if (data.error === 'authorization_pending') return json({ status: 'pending' }, 202)
    if (data.error === 'slow_down') return json({ status: 'pending', slowDown: true }, 202)
    if (data.error === 'expired_token' || data.error === 'authorization_declined' || data.error === 'bad_verification_code') return json({ status: 'denied', error: String(data.error) }, 403)
    return json({ error: 'Sign-in failed' }, 502)
  }
  const expiresIn = Number(data.expires_in)
  if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0) return json({ error: 'Sign-in failed' }, 502)
  const granted = new Set(String(data.scope ?? '').split(/\s+/))
  if (env.SNOWFLAKE_SCOPE!.split(/\s+/).some((s) => s && !granted.has(s))) return json({ error: 'Snowflake scope was not granted' }, 403)
  const ttl = edgeSessionTtlS(expiresIn)
  const { tid, oid } = claims(data.id_token)
  const edgeSession = await signGatewaySession({ tid, oid, snowflakeToken: data.access_token }, env.EDGE_SESSION_SECRET!, ttl)
  return json({ status: 'ok', edgeSession, expiresIn: ttl })
}

export function createGatewayHandlers() {
  return { '/session/start': start, '/session/poll': poll } as Record<string, (r: Request, e: never, rt: EdgeRuntime) => Promise<Response>>
}
