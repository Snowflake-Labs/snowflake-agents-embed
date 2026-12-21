// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Live embedder page: served by Playwright on WEB_SDK_E2E_EMBED_ORIGIN (an https origin that never resolves; the
 * route answers it), it loads the deployed edge's real /sdk.js and mounts against that edge. The edge under test
 * must list the origin in ALLOWED_EMBED_ORIGINS.
 *
 * embedder-jwt: the page's getToken fetches /dev/token from its own origin, and the route signs a fresh RS256 JWT
 * (new jti each call) with WEB_SDK_E2E_JWT_PRIVATE_KEY_FILE. oidc: getToken returns WEB_SDK_E2E_OIDC_TOKEN.
 * keypair-service and pat: no getToken. Tokens never land in the page source or the report.
 */
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { expect, type FrameLocator, type Page } from '@playwright/test'
import { SignJWT, importPKCS8 } from 'jose'

export const EMBED_ORIGIN = process.env.WEB_SDK_E2E_EMBED_ORIGIN || 'https://embedder-e2e.example.com'
export const LIVE_MODES = ['embedder-jwt', 'oidc', 'keypair-service', 'pat'] as const
export type LiveMode = (typeof LIVE_MODES)[number]

const TTL_S = 600

export function liveMode(): LiveMode {
  const m = process.env.E2E_AUTH_MODE ?? ''
  if (!(LIVE_MODES as readonly string[]).includes(m)) throw new Error(`E2E_AUTH_MODE must be one of ${LIVE_MODES.join(', ')}`)
  return m as LiveMode
}

/** The run overlay's edge first (run-cycle.sh), then the .env.test default. */
export function liveEdgeUrl(): string {
  const url = (process.env.WEB_SDK_EDGE_URL || process.env.WEB_SDK_E2E_EDGE_URL || '').replace(/\/+$/, '')
  if (!url.startsWith('https://')) throw new Error('set WEB_SDK_EDGE_URL (overlay) or WEB_SDK_E2E_EDGE_URL (.env.test) to the https edge under test')
  return url
}

/** Why this mode cannot run here, or null. */
export function liveSkipReason(mode: LiveMode): string | null {
  if (mode === 'oidc' && !process.env.WEB_SDK_E2E_OIDC_TOKEN) return 'oidc needs WEB_SDK_E2E_OIDC_TOKEN (an IdP access token for the test user)'
  if (mode === 'embedder-jwt' && !(process.env.WEB_SDK_E2E_SUBJECT && process.env.WEB_SDK_E2E_ROLE)) {
    return 'embedder-jwt needs WEB_SDK_E2E_SUBJECT and WEB_SDK_E2E_ROLE'
  }
  return null
}

async function jwtSigner(): Promise<() => Promise<string>> {
  const file = process.env.WEB_SDK_E2E_JWT_PRIVATE_KEY_FILE || 'apps/web-sdk/.keys/dev-embedder.pem'
  const pem = readFileSync(isAbsolute(file) ? file : resolve(process.cwd(), file), 'utf8')
  const issuer = process.env.WEB_SDK_JWT_ISSUER || process.env.WEB_SDK_E2E_JWT_ISSUER || ''
  const audience = process.env.WEB_SDK_JWT_AUDIENCE || process.env.WEB_SDK_E2E_JWT_AUDIENCE || ''
  if (!issuer || !audience) throw new Error('set WEB_SDK_JWT_ISSUER/AUDIENCE (overlay) or WEB_SDK_E2E_JWT_ISSUER/AUDIENCE (.env.test)')
  const key = await importPKCS8(pem, 'RS256')
  return async () => {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({ scp: `session:role:${process.env.WEB_SDK_E2E_ROLE}` })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(process.env.WEB_SDK_E2E_SUBJECT!)
      .setIssuedAt(now)
      .setExpirationTime(now + TTL_S)
      .setJti(crypto.randomUUID())
      .sign(key)
  }
}

export interface LivePage { app: FrameLocator; tokenCalls: () => Promise<number>; actions: () => Promise<{ kind: string }[]> }

export interface LiveOptions { allowedActions?: string[]; context?: Record<string, unknown> }

function pageHtml(edge: string, mode: LiveMode, opts: LiveOptions): string {
  const cfg = { edgeUrl: edge, perUser: mode === 'embedder-jwt' || mode === 'oidc', allowedActions: opts.allowedActions ?? [], context: opts.context }
  return `<!doctype html><meta charset="utf-8"><title>live embedder</title>
<style>html,body{margin:0;height:100%}#chat{height:100vh}</style>
<div id="chat"></div>
<script src="${edge}/sdk.js"></script>
<script>
const cfg = ${JSON.stringify(cfg).replace(/</g, '\\u003c')};
window.__tokenCalls = 0; window.__actions = [];
const opts = { edgeUrl: cfg.edgeUrl, allowedActions: cfg.allowedActions, context: cfg.context,
  onAction: (a) => { window.__actions.push(a); return { ok: true, message: 'Applied ' + a.kind } } };
if (cfg.perUser) opts.getToken = async () => {
  window.__tokenCalls += 1;
  const r = await fetch('/dev/token', { cache: 'no-store' });
  if (!r.ok) throw new Error('token ' + r.status);
  return r.json();
};
window.__chat = SnowflakeAgents.mount('#chat', opts);
</script>`
}

export async function openLive(page: Page, opts: LiveOptions = {}): Promise<LivePage> {
  const mode = liveMode()
  const edge = liveEdgeUrl()
  const sign = mode === 'embedder-jwt' ? await jwtSigner() : null
  await page.route((url) => url.origin === EMBED_ORIGIN, async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/dev/token') {
      const token = sign ? await sign() : process.env.WEB_SDK_E2E_OIDC_TOKEN ?? ''
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify({ token, expiresIn: TTL_S }) })
    }
    if (path === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: pageHtml(edge, mode, opts) })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto(`${EMBED_ORIGIN}/`)
  return {
    app: page.frameLocator('#chat iframe'),
    tokenCalls: () => page.evaluate(() => (window as any).__tokenCalls as number),
    actions: () => page.evaluate(() => (window as any).__actions as { kind: string }[]),
  }
}

export async function liveAsk(app: FrameLocator, text: string): Promise<void> {
  const box = app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
  await expect(box).toBeVisible({ timeout: 60_000 })
  // A send before /api/agents resolves has no agent and is dropped. The agent pill renders
  // nothing until agents load, then "Select agent" until one is active.
  const pill = app.locator('.agent-pill-label')
  await expect(pill).toBeVisible({ timeout: 60_000 })
  await expect(pill).not.toHaveText('Select agent', { timeout: 60_000 })
  await box.click()
  await box.fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.turn-user').last()).toBeVisible({ timeout: 15_000 })
}
