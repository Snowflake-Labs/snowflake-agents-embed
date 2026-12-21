// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Fetch a JWT from the SAP ICF service and the issuer certificate, then verify the token with the same code the edge
// runs (packages/sap-edge verifyAbapJwt). Reads apps/sap/.env; prints only claims, never the password or the token.
//   npx tsx apps/sap/scripts/lib/verify-live-jwt.mts
import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Agent, request } from 'node:https'
import { decodeJwt } from 'jose'
import { verifyAbapJwt } from '../../../../packages/sap-edge/src/abap-jwt.ts'

function env(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of readFileSync('apps/sap/.env', 'utf8').split('\n')) {
    const i = line.indexOf('=')
    if (i > 0 && !line.startsWith('#')) out[line.slice(0, i)] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

const e = env()
const agent = new Agent({ rejectUnauthorized: e.SAP_INSECURE_TLS !== '1' })
const auth = 'Basic ' + Buffer.from(`${e.SAP_DEPLOY_USER}:${e.SAP_DEPLOY_PASSWORD}`).toString('base64')

function get(route: string): Promise<any> {
  const url = new URL(`${e.SAP_BASE_URL}/sap/bc/zsfagents/${route}?sap-client=${e.SAP_CLIENT}`)
  return new Promise((resolve, reject) => {
    const req = request(url, { agent, headers: { Authorization: auth, 'X-SfAgents': '1' } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(`${route}: HTTP ${res.statusCode} ${body.slice(0, 200)}`))))
    })
    req.on('error', reject)
    req.end()
  })
}

const issuer = await get('issuer')
const minted = await get('jwt')
const spki = new X509Certificate(issuer.certPem).publicKey.export({ type: 'spki', format: 'pem' }).toString()
const claims = decodeJwt(minted.token)
const verdict = await verifyAbapJwt(minted.token, {
  SAP_JWT_ISSUERS: JSON.stringify({ [issuer.issuer]: { keys: [{ kid: issuer.kid, publicKey: spki }] } }),
  SAP_JWT_AUDIENCE: String(claims.aud),
} as never)
console.log(JSON.stringify({ kid: issuer.kid, iss: claims.iss, sub: claims.sub, aud: claims.aud, ttl: Number(claims.exp) - Number(claims.iat), verdict }))
process.exit(verdict.ok ? 0 : 1)
