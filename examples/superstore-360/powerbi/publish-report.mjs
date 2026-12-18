#!/usr/bin/env node
// Publishes the Superstore 360 sample (model/ + report/) to a Fabric workspace with a service principal and
// refreshes the model. Creates on first run, updates in place after. The report expects the Snowflake Agent
// visual as an organizational visual (Admin portal > Organizational visuals); a private visual embedded through
// the Fabric definition API does not load in the service.
//
//   node examples/superstore-360/powerbi/publish-report.mjs [--grant user@contoso.com[:Viewer|Contributor]]...
//
// Reads PBI_TENANT_ID, PBI_CLIENT_ID, PBI_CLIENT_SECRET, PBI_WORKSPACE_ID from apps/powerbi/.env.test then
// apps/powerbi/.env (process env wins). Never logs secrets.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { request } from 'node:https'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const MODEL_NAME = 'Superstore 360'
const REPORT_NAME = 'Superstore 360'

for (const file of ['apps/powerbi/.env.test', 'apps/powerbi/.env']) {
  let text = ''
  try { text = readFileSync(resolve(repo, file), 'utf8') } catch { continue }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const i = line.indexOf('=')
    if (!line || line.startsWith('#') || i < 0) continue
    const key = line.slice(0, i).trim()
    if (!process.env[key]) process.env[key] = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
  }
}
const missing = ['PBI_TENANT_ID', 'PBI_CLIENT_ID', 'PBI_CLIENT_SECRET', 'PBI_WORKSPACE_ID'].filter((k) => !process.env[k])
if (missing.length) die(`missing env: ${missing.join(', ')}`)
const { PBI_TENANT_ID: tenant, PBI_CLIENT_ID: clientId, PBI_CLIENT_SECRET: clientSecret, PBI_WORKSPACE_ID: ws } = process.env

const grants = []
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] !== '--grant' || !process.argv[i + 1]) die(`usage: publish-report.mjs [--grant upn[:Viewer|Contributor]]...`)
  const [upn, role = 'Viewer'] = process.argv[++i].split(':')
  if (!['Viewer', 'Contributor', 'Member', 'Admin'].includes(role)) die(`unknown role ${role}`)
  grants.push({ upn, role })
}

function die(msg) {
  console.error(`publish-report: ${msg}`)
  process.exit(1)
}

const b64 = (text) => Buffer.from(text).toString('base64')
const part = (path, text) => ({ path, payload: b64(text), payloadType: 'InlineBase64' })

function definitionParts(root, substitute = {}) {
  const parts = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else {
        const text = Object.entries(substitute).reduce((t, [k, v]) => t.split(k).join(v), readFileSync(p, 'utf8'))
        parts.push(part(relative(root, p).split('\\').join('/'), text))
      }
    }
  }
  walk(root)
  return parts
}

async function json(res, what) {
  if (!res.ok) die(`${what} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`)
  const text = await res.text()
  return text ? JSON.parse(text) : {}
}

/** fetch() reports EPIPE when the server answers a large body early; node:https surfaces the status. */
function postLarge(url, headers, body) {
  return new Promise((ok, fail) => {
    const req = request(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const h = new Headers()
        for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h.set(k, v)
        const status = res.statusCode ?? 0
        ok(new Response(status === 202 || status === 204 ? null : Buffer.concat(chunks), { status, headers: h }))
      })
    })
    req.on('error', fail)
    req.end(body)
  })
}

async function token(scope) {
  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope }),
  })
  return (await json(res, 'service principal token')).access_token
}

async function awaitOperation(res, fabric) {
  if (res.status !== 202) return json(res, 'Fabric request')
  const url = res.headers.get('location')
  for (let i = 0; url && i < 90; i++) {
    await new Promise((r) => setTimeout(r, 2_000))
    const st = await json(await fetch(url, { headers: { authorization: `Bearer ${fabric}` } }), 'operation poll')
    if (st.status === 'Succeeded') return
    if (st.status === 'Failed') die(`Fabric operation failed: ${st.error?.errorCode ?? ''} ${st.error?.message ?? ''}`)
  }
  if (url) die('Fabric operation timed out')
}

async function upsert(base, name, definition, fh, fabric) {
  const find = async () => (await json(await fetch(base, { headers: fh }), 'list items')).value.find((x) => x.displayName === name)
  const existing = await find()
  const body = JSON.stringify(existing ? { definition } : { displayName: name, definition })
  await awaitOperation(await postLarge(existing ? `${base}/${existing.id}/updateDefinition` : base, fh, body), fabric)
  const item = existing ?? (await find())
  if (!item) die(`${name} not found after publish`)
  console.log(`${existing ? 'updated' : 'created'} ${name} (${item.id})`)
  return item
}

const fabric = await token('https://api.fabric.microsoft.com/.default')
const pbi = await token('https://analysis.windows.net/powerbi/api/.default')
const fh = { authorization: `Bearer ${fabric}`, 'content-type': 'application/json' }
const ph = { authorization: `Bearer ${pbi}`, 'content-type': 'application/json' }
const fabricWs = `https://api.fabric.microsoft.com/v1/workspaces/${ws}`
const pbiWs = `https://api.powerbi.com/v1.0/myorg/groups/${ws}`

const model = await upsert(`${fabricWs}/semanticModels`, MODEL_NAME, { parts: definitionParts(join(here, 'model')) }, fh, fabric)

const refreshes = `${pbiWs}/datasets/${model.id}/refreshes`
await json(await fetch(refreshes, { method: 'POST', headers: ph, body: JSON.stringify({ type: 'full' }) }), 'start refresh')
for (let i = 0; ; i++) {
  await new Promise((r) => setTimeout(r, 3_000))
  const status = (await json(await fetch(`${refreshes}?$top=1`, { headers: ph }), 'refresh status')).value[0]?.status
  if (status === 'Completed') break
  if (status === 'Failed') die('model refresh failed; check the semantic model refresh history in the workspace')
  if (i === 60) die('model refresh timed out')
}
console.log('refreshed model')

const parts = [...definitionParts(join(here, 'report'), { __SEMANTIC_MODEL_ID__: model.id })]
const report = await upsert(`${fabricWs}/reports`, REPORT_NAME, { parts }, fh, fabric)

const users = (await json(await fetch(`${pbiWs}/users`, { headers: ph }), 'list workspace users')).value
for (const { upn, role } of grants) {
  const current = users.find((u) => u.emailAddress?.toLowerCase() === upn.toLowerCase())
  if (current) {
    console.log(`workspace access for ${upn}: already ${current.groupUserAccessRight}`)
    continue
  }
  await json(await fetch(`${pbiWs}/users`, {
    method: 'POST',
    headers: ph,
    body: JSON.stringify({ emailAddress: upn, groupUserAccessRight: role, principalType: 'User' }),
  }), `grant ${role}`)
  console.log(`granted ${role} on the workspace to ${upn}`)
}
console.log(`open: https://app.powerbi.com/groups/${ws}/reports/${report.id}`)
