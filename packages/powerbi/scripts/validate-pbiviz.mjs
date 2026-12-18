#!/usr/bin/env node
// Validates a packaged .pbiviz: capabilities shape, API version and no leftover placeholders or secrets.
import { execFileSync } from 'node:child_process'

const file = process.argv[2]
if (!file) { console.error('usage: validate-pbiviz.mjs <file.pbiviz> [--expect-no-secret]'); process.exit(2) }
const noSecret = process.argv.includes('--expect-no-secret')
const read = (p) => execFileSync('unzip', ['-p', file, p], { maxBuffer: 64 * 1024 * 1024 }).toString('utf8')
const fail = (m) => { console.error(`pbiviz invalid: ${m}`); process.exit(1) }

const pkg = JSON.parse(read('package.json'))
const resource = JSON.parse(read(pkg.resources?.[0]?.file ?? fail('package.json lists no resource')))
const apiVersion = resource.apiVersion
if (!/^\d+\.\d+\.\d+$/.test(apiVersion ?? '')) fail('missing apiVersion')
if (Number(apiVersion.split('.')[0]) < 5) fail(`apiVersion ${apiVersion} is too old`)
const visualJson = resource.capabilities
if (!Array.isArray(visualJson?.dataRoles) || !visualJson.dataRoles.length) fail('capabilities.dataRoles is empty')
const roles = new Set(visualJson.dataRoles.map((r) => r.name))
for (const m of visualJson.dataViewMappings ?? []) {
  const used = JSON.stringify(m).match(/"in":"([^"]+)"/g) ?? []
  for (const u of used) if (!roles.has(u.slice(6, -1))) fail(`mapping references unknown role ${u}`)
}
const all = execFileSync('unzip', ['-p', file], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
const left = all.match(/__(?:POWERBI_[A-Z_]+|EDGE_URL|AAD_RESOURCE_URI)__/g)
if (left) fail(`unreplaced placeholders: ${[...new Set(left)].join(', ')}`)
if (noSecret && /__POWERBI_SHARED_SECRET__|AGENTS_SHARED_SECRET/.test(all)) fail('secret marker present')
console.log(`ok ${file} (apiVersion ${apiVersion})`)
