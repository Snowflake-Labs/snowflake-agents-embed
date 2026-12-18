// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Print the SAP_JWT_ISSUERS JSON for this SAP system: the signing certificate from the ICF /issuer route, as an SPKI key.
// An existing SAP_JWT_ISSUERS value (argv[2], optional) is merged so a rotated-out key stays valid until its tokens expire.
// Reads apps/sap/.env; prints no credentials.
//   npx tsx apps/sap/scripts/lib/issuers.mts [<current SAP_JWT_ISSUERS>]
import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Agent, request } from 'node:https'

const e: Record<string, string> = {}
for (const line of readFileSync('apps/sap/.env', 'utf8').split('\n')) {
  const i = line.indexOf('=')
  if (i > 0 && !line.startsWith('#')) e[line.slice(0, i)] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
}
const agent = new Agent({ rejectUnauthorized: e.SAP_INSECURE_TLS !== '1' })
const auth = 'Basic ' + Buffer.from(`${e.SAP_DEPLOY_USER}:${e.SAP_DEPLOY_PASSWORD}`).toString('base64')
const url = new URL(`${e.SAP_BASE_URL}/sap/bc/zsfagents/issuer?sap-client=${e.SAP_CLIENT}`)

const issuer = await new Promise<{ issuer: string; kid: string; certPem: string }>((resolve, reject) => {
  const req = request(url, { agent, headers: { Authorization: auth, 'X-SfAgents': '1' } }, (res) => {
    let body = ''
    res.on('data', (c) => (body += c))
    res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(`/issuer: HTTP ${res.statusCode}`))))
  })
  req.on('error', reject)
  req.end()
})

const spki = new X509Certificate(issuer.certPem).publicKey.export({ type: 'spki', format: 'pem' }).toString()
const merged: Record<string, { keys: { kid: string; publicKey: string }[] }> = process.argv[2] ? JSON.parse(process.argv[2]) : {}
const keys = (merged[issuer.issuer]?.keys ?? []).filter((k) => k.kid !== issuer.kid)
merged[issuer.issuer] = { keys: [{ kid: issuer.kid, publicKey: spki }, ...keys] }
console.log(JSON.stringify(merged))
