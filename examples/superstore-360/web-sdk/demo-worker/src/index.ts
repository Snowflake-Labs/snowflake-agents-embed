// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Demo site for the deployed web-sdk edge: serves the plain-html example and signs embedder tokens for ONE fixed
 * user. Every route requires a valid Cloudflare Access JWT (Cf-Access-Jwt-Assertion), so the minter is never
 * reachable without an Access login. The subject and role are Worker vars, never read from the request.
 */
import { SignJWT, createRemoteJWKSet, importPKCS8, jwtVerify, type JWTVerifyGetKey } from 'jose'

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> }
  EDGE_URL: string
  DEMO_SUBJECT: string
  DEMO_ROLE: string
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  WEB_SDK_JWT_PRIVATE_KEY: string
  WEB_SDK_JWT_ISSUER: string
  WEB_SDK_JWT_AUDIENCE: string
}

const TTL_S = 600
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

let remoteJwks: { domain: string; get: JWTVerifyGetKey } | undefined
function accessKeys(domain: string): JWTVerifyGetKey {
  if (remoteJwks?.domain !== domain) {
    remoteJwks = { domain, get: createRemoteJWKSet(new URL(`https://${domain}/cdn-cgi/access/certs`)) }
  }
  return remoteJwks.get
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, 'content-type': 'application/json' } })
}

function misconfigured(env: Env): boolean {
  return !env.ACCESS_TEAM_DOMAIN || env.ACCESS_TEAM_DOMAIN.startsWith('REPLACE') || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith('REPLACE')
}

/** True only for a live Access JWT issued for this app's AUD. Fails closed on any error. */
export async function accessOk(request: Request, env: Env, keys: JWTVerifyGetKey = accessKeys(env.ACCESS_TEAM_DOMAIN)): Promise<boolean> {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion')
  if (!jwt || misconfigured(env)) return false
  try {
    await jwtVerify(jwt, keys, { issuer: `https://${env.ACCESS_TEAM_DOMAIN}`, audience: env.ACCESS_AUD })
    return true
  } catch {
    return false
  }
}

async function mintToken(request: Request, env: Env): Promise<Response> {
  const site = request.headers.get('sec-fetch-site')
  if (request.method !== 'GET' || (site && site !== 'same-origin')) return json({ error: 'forbidden' }, 403)
  if (!env.WEB_SDK_JWT_PRIVATE_KEY || !env.WEB_SDK_JWT_ISSUER || !env.WEB_SDK_JWT_AUDIENCE) return json({ error: 'not configured' }, 500)
  const key = await importPKCS8(env.WEB_SDK_JWT_PRIVATE_KEY, 'RS256')
  const now = Math.floor(Date.now() / 1000)
  const token = await new SignJWT({ scp: `session:role:${env.DEMO_ROLE}` })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(env.WEB_SDK_JWT_ISSUER)
    .setAudience(env.WEB_SDK_JWT_AUDIENCE)
    .setSubject(env.DEMO_SUBJECT)
    .setJti(crypto.randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + TTL_S)
    .sign(key)
  return json({ token, expiresIn: TTL_S })
}

export async function handle(request: Request, env: Env, keys?: JWTVerifyGetKey): Promise<Response> {
  if (!(await accessOk(request, env, keys))) return new Response('Forbidden', { status: 403, headers: HEADERS })
  const path = new URL(request.url).pathname
  if (path === '/config.json') return json({ edgeUrl: env.EDGE_URL, jwt: true })
  if (path === '/dev/token') return mintToken(request, env)
  const res = await env.ASSETS.fetch(request)
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v)
  return out
}

export default { fetch: (request: Request, env: Env) => handle(request, env) }
