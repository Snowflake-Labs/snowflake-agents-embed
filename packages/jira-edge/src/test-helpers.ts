// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// A loopback JWKS standing in for Forge, a FIT signer and an issuer key, for the edge tests.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { exportJWK, exportPKCS8, generateKeyPair, SignJWT, type KeyLike } from 'jose'
import { FORGE_FIT_ISSUER } from './forge-fit'

export const APP_ARI = 'ari:cloud:ecosystem::app/0b9f2c3e-1111-4222-8333-444455556666'
export const INSTALL = 'ari:cloud:ecosystem::installation/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
export const API_BASE = 'https://api.atlassian.com/ex/jira/11111111-2222-4333-8444-555555555555'
export const ACCOUNT = '712020:abc'
export const FORGE_ORIGIN = 'https://abc123.cdn.prod.atlassian-dev.net'

export interface FakeForge {
  jwksUrl: string
  /** `module` is the Forge module key (default the issue panel); `null` leaves it out. */
  sign(over?: { claims?: Record<string, unknown>; aud?: string; module?: string | null }): Promise<string>
  close(): Promise<void>
}

export async function startFakeForge(): Promise<FakeForge> {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: 'forge', alg: 'RS256' }] })
  const server: Server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(jwks))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    jwksUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks.json`,
    sign: (over = {}) => signFit(privateKey, over),
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

export const UI_MODULE = 'snowflake-agents-issue-panel'
export const PORTAL_MODULE_KEY = 'snowflake-agents-portal'
export const TRIGGER_MODULE_KEY = 'snowflake-agents-comments'

function signFit(key: KeyLike, over: { claims?: Record<string, unknown>; aud?: string; module?: string | null }): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const moduleKey = over.module === undefined ? UI_MODULE : over.module
  return new SignJWT({
    app: {
      installationId: INSTALL,
      apiBaseUrl: API_BASE,
      environment: { type: 'PRODUCTION' },
      ...(moduleKey ? { module: { type: 'jira:issuePanel', key: moduleKey } } : {}),
    },
    principal: ACCOUNT,
    ...over.claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'forge' })
    .setIssuer(FORGE_FIT_ISSUER)
    .setAudience(over.aud ?? APP_ARI)
    .setIssuedAt(now)
    .setExpirationTime(now + 25)
    .setJti(crypto.randomUUID())
    .sign(key)
}

export async function issuerPrivateKey(): Promise<string> {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true })
  return exportPKCS8(privateKey)
}
