#!/usr/bin/env node
// Packages dist/visual.js + dist/visual.css into a .pbiviz and stamps deploy-time config.
// Usage: POWERBI_EDGE_URL=https://edge.example.com [POWERBI_AUTH_MODE=entra-sso|gateway|shared-secret]
//        [POWERBI_AAD_RESOURCE_URI=api://...] [POWERBI_SHARED_SECRET=...] node scripts/package-pbiviz.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zipSync, strToU8 } from 'fflate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function validateOptions({ edgeUrl, authMode = 'entra-sso', aadResourceUri, sharedSecret, allowSharedSecret = process.env.ALLOW_POWERBI_SHARED_SECRET_BUILD === '1' }) {
  if (!edgeUrl) throw new Error('POWERBI_EDGE_URL is required')
  let u
  try { u = new URL(edgeUrl) } catch { throw new Error('POWERBI_EDGE_URL must be a URL') }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash) throw new Error('POWERBI_EDGE_URL must be a bare https origin')
  if (!['entra-sso', 'gateway', 'shared-secret'].includes(authMode)) throw new Error('POWERBI_AUTH_MODE must be entra-sso, gateway or shared-secret')
  if (authMode === 'shared-secret' && !allowSharedSecret) throw new Error('shared-secret builds embed a secret in the bundle; set ALLOW_POWERBI_SHARED_SECRET_BUILD=1 to opt in (trusted tenants only)')
  if (authMode === 'entra-sso' && !aadResourceUri) throw new Error('POWERBI_AAD_RESOURCE_URI is required for entra-sso')
  if (authMode === 'shared-secret' && !sharedSecret) throw new Error('POWERBI_SHARED_SECRET is required for shared-secret')
  return { edgeUrl: u.origin, authMode, aadResourceUri: authMode === 'entra-sso' ? aadResourceUri : '', sharedSecret: authMode === 'shared-secret' ? sharedSecret : '' }
}

export function stampCapabilities(capabilities, { edgeUrl, authMode, aadResourceUri }) {
  const privileges = []
  for (const p of capabilities.privileges ?? []) {
    if (p.name === 'WebAccess') {
      privileges.push({ ...p, parameters: [edgeUrl] })
    } else if (p.name === 'AADAuthentication') {
      if (authMode === 'entra-sso') privileges.push({ ...p, parameters: { COM: aadResourceUri } })
    } else privileges.push(p)
  }
  return { ...capabilities, privileges }
}

export function stampBundle(js, { edgeUrl, authMode, sharedSecret }) {
  const swap = (s, k, v) => ['\'', '"', '`'].reduce((acc, q) => acc.split(`${q}${k}${q}`).join(JSON.stringify(v)), s)
  let out = swap(js, '__POWERBI_EDGE_URL__', edgeUrl)
  out = swap(out, '__POWERBI_AUTH_MODE__', authMode)
  out = swap(out, '__POWERBI_SHARED_SECRET__', sharedSecret)
  const left = out.match(/__POWERBI_(EDGE_URL|AUTH_MODE|SHARED_SECRET)__/)
  if (left) throw new Error(`unreplaced bundle placeholder ${left[0]}`)
  return out
}

export function buildPbiviz({ pbiviz, capabilities, js, css, iconPng }, opts) {
  const o = validateOptions(opts)
  const guid = pbiviz.visual.guid
  const resourcePath = `resources/${guid}.pbiviz.json`
  const resource = {
    visual: pbiviz.visual,
    apiVersion: pbiviz.apiVersion,
    author: pbiviz.author,
    assets: { icon: Buffer.from(iconPng).toString('base64') },
    externalJS: [],
    stringResources: [],
    capabilities: stampCapabilities(capabilities, o),
    content: { js: stampBundle(js, o), css, iconBase64: Buffer.from(iconPng).toString('base64') },
    visualEntryPoint: 'Visual',
  }
  const pkg = {
    version: pbiviz.visual.version,
    author: pbiviz.author,
    resources: [{ resourceId: 'rId0', sourceType: 5, file: resourcePath }],
    visual: pbiviz.visual,
    metadata: { pbivizjson: { resourceId: 'rId0' }, stringResources: [], images: { iconImage: { resourceId: 'rId1' } } },
  }
  return zipSync({
    'package.json': strToU8(JSON.stringify(pkg)),
    [resourcePath]: strToU8(JSON.stringify(resource)),
  })
}

function main() {
  const read = (p) => readFileSync(join(root, p))
  const dist = (n) => (existsSync(join(root, 'dist', n)) ? read(`dist/${n}`) : null)
  const js = dist('visual.js')
  if (!js) throw new Error('dist/visual.js missing; run npm run build first')
  const bytes = buildPbiviz(
    {
      pbiviz: JSON.parse(read('pbiviz.json')),
      capabilities: JSON.parse(read('capabilities.json')),
      js: js.toString('utf8'),
      css: (dist('visual.css') ?? Buffer.from('')).toString('utf8'),
      iconPng: read('assets/icon.png'),
    },
    {
      edgeUrl: process.env.POWERBI_EDGE_URL,
      authMode: process.env.POWERBI_AUTH_MODE || 'entra-sso',
      aadResourceUri: process.env.POWERBI_AAD_RESOURCE_URI,
      sharedSecret: process.env.POWERBI_SHARED_SECRET,
    },
  )
  const out = join(root, 'dist', 'snowflakeAgents.pbiviz')
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, bytes)
  console.log(`wrote ${out} (${(bytes.length / 1024).toFixed(0)} KiB)`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main() } catch (e) { console.error(e.message); process.exit(1) }
}
