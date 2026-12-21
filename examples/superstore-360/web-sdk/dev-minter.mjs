// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Dev-only embedder token minter: stands in for your backend in embedder-jwt mode.
 *
 * `GET /dev/token` returns `{ token, expiresIn }`: an RS256 JWT signed with the key that
 * apps/web-sdk/scripts/dev-keygen.sh wrote to apps/web-sdk/.keys/dev-embedder.pem, with
 * iss/aud from apps/web-sdk/.env (WEB_SDK_JWT_ISSUER, WEB_SDK_JWT_AUDIENCE).
 *
 * The subject, role and tenant come from DEV_JWT_SUBJECT (required), DEV_JWT_ROLE (required) and
 * DEV_JWT_TENANT (optional) in the shell, never from the request: this key can assert any user, so it
 * signs only for the one dedicated test user you name. It refuses NODE_ENV=production, non-loopback
 * binds and cross-site requests. A real embedder signs on its own backend, for the signed-in user.
 *
 * Use it as a Vite plugin (`devMinter()`, `vite serve` only) or as a plain handler (`createDevMinter()`).
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SignJWT, importPKCS8 } from 'jose'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ENV_FILE = process.env.ENV_FILE ?? join(ROOT, 'apps/web-sdk/.env')
const KEY_FILE = join(process.env.WEB_SDK_KEYS_DIR ?? join(ROOT, 'apps/web-sdk/.keys'), 'dev-embedder.pem')
const TTL_S = 600
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

/** Same reading rules as scripts/lib/env.sh envval: first match, surrounding quotes stripped. */
function envval(text, key) {
  const m = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'mi'))
  return m ? m[1].trim().replace(/^(["'])(.*)\1$/, '$2') : ''
}

export function assertDevOnly(host) {
  if (process.env.NODE_ENV === 'production') throw new Error('dev-minter: refusing to run with NODE_ENV=production.')
  if (host === true || (typeof host === 'string' && !LOOPBACK.has(host))) {
    throw new Error(`dev-minter: refusing to serve on non-loopback host "${host}". Bind to localhost.`)
  }
}

/** Returns a Node (req, res) handler for GET /dev/token. Throws at creation if anything is missing. */
export async function createDevMinter() {
  assertDevOnly(undefined)
  let envText, pem
  try { envText = readFileSync(ENV_FILE, 'utf8') } catch { throw new Error(`dev-minter: ${ENV_FILE} not found (copy apps/web-sdk/.env.example).`) }
  try { pem = readFileSync(KEY_FILE, 'utf8') } catch { throw new Error(`dev-minter: ${KEY_FILE} not found; run apps/web-sdk/scripts/dev-keygen.sh.`) }
  const issuer = envval(envText, 'WEB_SDK_JWT_ISSUER')
  const audience = envval(envText, 'WEB_SDK_JWT_AUDIENCE')
  const subject = process.env.DEV_JWT_SUBJECT ?? ''
  const role = process.env.DEV_JWT_ROLE ?? ''
  const tenant = process.env.DEV_JWT_TENANT ?? ''
  if (!issuer || !audience) throw new Error('dev-minter: set WEB_SDK_JWT_ISSUER and WEB_SDK_JWT_AUDIENCE in apps/web-sdk/.env.')
  if (!subject || !role) throw new Error('dev-minter: set DEV_JWT_SUBJECT (the test user\'s LOGIN_NAME) and DEV_JWT_ROLE in the shell.')
  const key = await importPKCS8(pem, 'RS256')

  return async function devToken(req, res) {
    const site = req.headers['sec-fetch-site']
    if (req.method !== 'GET' || (site && site !== 'same-origin')) {
      res.statusCode = 403
      res.end()
      return
    }
    const now = Math.floor(Date.now() / 1000)
    const token = await new SignJWT({ scp: `session:role:${role}`, ...(tenant ? { tenant } : {}) })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt(now)
      .setExpirationTime(now + TTL_S)
      .setJti(crypto.randomUUID())
      .sign(key)
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify({ token, expiresIn: TTL_S }))
  }
}

/** Vite plugin: mounts /dev/token on `vite serve` only, so a production build never contains it. */
export function devMinter() {
  return {
    name: 'snowflake-agents-dev-minter',
    apply: 'serve',
    async configureServer(server) {
      assertDevOnly(server.config.server.host)
      const handler = await createDevMinter()
      server.middlewares.use('/dev/token', (req, res) => {
        handler(req, res).catch((e) => {
          res.statusCode = 500
          res.end(String(e?.message ?? e))
        })
      })
    },
  }
}
