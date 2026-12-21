#!/usr/bin/env node
// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Keeps hosts thin and the shared packages host-neutral (docs/adding-a-host.md):
// 1. Hosts import shared packages only through their exports map, never `src/` or a relative
//    path (except chat-core/config, the shared vite/test config), and only chat-core's public
//    seams (host, api, types, styles, writeback; test only from tests).
// 2. Shared packages import no host package and name no host outside comments and tests,
//    except the allowlisted files below.
// 3. Each host package stays under its non-test source LOC budget.
// 4. The published client (CLIENT_PKG) imports no workspace package, and only CLIENT_IMPORTERS
//    import it, through its exports map.
// 5. A host's renderMessageExtension passes the whole block on: destructuring it without streaming
//    and autoApplyScope silently stops write-back from ever auto-running.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostNameIn } from './host-names.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCOPE = '@snowflake-agents-embed/'
const SHARED = ['chat-core', 'cortex-server', 'edge-core']
const CHAT_CORE_PUBLIC = ['host', 'api', 'types', 'styles', 'writeback']
// The embed SDK is published to npm under its own scope, so it cannot lean on source-only workspaces.
const CLIENT_PKG = 'web-sdk-client'
const CLIENT_NAME = '@snowflake-agents/web-sdk'
const CLIENT_IMPORTERS = ['web-sdk', 'web-sdk-edge']

// file (relative to the repo root) -> why it may name a host in code
const HOST_NAME_ALLOWLIST = {
  'packages/cortex-server/src/auth/entra-token.ts':
    "Entra SSO validation pins Microsoft's published Teams client app IDs",
  'packages/chat-core/src/test/identities.ts': 'test fixture names the demo Atlassian MCP connector (JIRA_MCP), not the Jira host',
  'packages/cortex-server/src/test/identities.ts': 'test fixture names the demo Atlassian MCP connector (JIRA_MCP), not the Jira host',
}

// Non-test source LOC (ts, tsx, css under src/). Set from the post-refactor sizes plus headroom;
// raise one only with a reason in the PR. Unlisted hosts get DEFAULT_BUDGET.
const LOC_BUDGET = {
  tab: 700,
  tableau: 2100,
  server: 1900,
  'tableau-server': 850,
  'teams-edge': 1400,
  'tableau-edge': 550,
  powerbi: 1300,
  'powerbi-server': 300,
  'powerbi-edge': 700,
  sigma: 1400,
  'sigma-server': 400,
  'sigma-edge': 550,
  salesforce: 1300,
  'salesforce-server': 500,
  'salesforce-edge': 700,
  slack: 400,
  // Events API, interactivity, App Home, assistant pane and Block Kit/PNG rendering in one server.
  'slack-server': 3300,
  // Serves the SPA and runs the two-step Slack OIDC + Snowflake/Entra account-link flow.
  'slack-edge': 1400,
  'web-sdk': 1300,
  'web-sdk-server': 500,
  'web-sdk-edge': 1150,
  'web-sdk-client': 900,
  servicenow: 1300,
  'servicenow-server': 550,
  // Serves the SPA, verifies the instance-signed JWT and fronts the Snowflake OAuth broker.
  'servicenow-edge': 1000,
  jira: 1200,
  // Comment bot (dispatch, Markdown to ADF, chart PNGs, permission-checked write-back) and the JSM portal guard.
  'jira-server': 1900,
  // Forge FIT verification, the External OAuth issuer wiring and the comment-event filter.
  'jira-edge': 1200,
  // Four surfaces (FLP, object page, Work Zone, SAP GUI) share one bridge, with confirmed write-back kinds.
  sap: 1400,
  'sap-server': 450,
  // Serves the SPA, verifies ABAP- and XSUAA-signed JWTs and re-issues them through the External OAuth issuer.
  'sap-edge': 1300,
}
const DEFAULT_BUDGET = 1500

const isTest = (f) => /\.test\.tsx?$|[\\/]test-setup\.ts$|[\\/]e2e[\\/]/.test(f)
const isSource = (f) => /\.(ts|tsx|mts|mjs|css)$/.test(f) && !f.endsWith('.d.ts')

function walk(dir) {
  let out = []
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out = out.concat(walk(p))
    else if (isSource(p)) out.push(p)
  }
  return out
}

function specifiers(text) {
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bvi\.mock\(\s*|\brequire\(\s*)['"]([^'"]+)['"]/g
  return [...text.matchAll(re)].map((m) => m[1])
}

// Drops block and line comments, keeping newlines so line numbers hold. Good enough for a lint: a `//` inside a string only hides
// the rest of that line, which can miss a match but never invents one.
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).replace(/(^|[^:'"\w])\/\/.*$/gm, '$1')
}

function exportsAllow(pkg, subpath) {
  const exp = JSON.parse(readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8')).exports ?? {}
  return Object.keys(exp).some((key) => {
    const k = key.replace(/^\.\/?/, '')
    return k.endsWith('*') ? subpath.startsWith(k.slice(0, -1)) : subpath === k
  })
}

// Tracked workspaces only, so ignored local leftovers under packages/ do not count.
const packages = execFileSync('git', ['ls-files', 'packages/*/package.json'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .map((f) => f.split('/')[1])
const hosts = packages.filter((p) => !SHARED.includes(p))
const errors = []
const rel = (f) => relative(ROOT, f)

for (const host of hosts) {
  const dir = join(ROOT, 'packages', host)
  const files = [...walk(join(dir, 'src')), ...walk(dir).filter((f) => dirname(f) === dir)]
  for (const file of files) {
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (host === CLIENT_PKG) {
        if (spec.startsWith(SCOPE) || spec.startsWith(`${CLIENT_NAME}/`)) {
          errors.push(`${rel(file)}: the published client imports a workspace package (${spec})`)
        } else if (spec.startsWith('.') && !rel(resolve(dirname(file), spec)).startsWith(`packages/${CLIENT_PKG}/`)) {
          errors.push(`${rel(file)}: the published client imports outside its package (${spec})`)
        }
        continue
      }
      if (spec === CLIENT_NAME || spec.startsWith(`${CLIENT_NAME}/`)) {
        if (!CLIENT_IMPORTERS.includes(host)) errors.push(`${rel(file)}: only ${CLIENT_IMPORTERS.join(', ')} may import ${spec}`)
        else if (!exportsAllow(CLIENT_PKG, spec.slice(CLIENT_NAME.length + 1))) {
          errors.push(`${rel(file)}: ${spec} is not in ${CLIENT_PKG}'s exports`)
        }
        continue
      }
      if (spec.startsWith(SCOPE)) {
        const [pkg, ...rest] = spec.slice(SCOPE.length).split('/')
        const subpath = rest.join('/')
        if (hosts.includes(pkg) && pkg !== host) {
          errors.push(`${rel(file)}: host imports another host (${spec})`)
        }
        if (!SHARED.includes(pkg)) continue
        if (/(^|\/)src(\/|$)/.test(subpath)) errors.push(`${rel(file)}: deep src import ${spec}`)
        else if (!exportsAllow(pkg, subpath)) errors.push(`${rel(file)}: ${spec} is not in ${pkg}'s exports`)
        if (pkg === 'chat-core') {
          const seam = subpath.split('/')[0]
          const ok = CHAT_CORE_PUBLIC.includes(seam) || (seam === 'test' && isTest(file))
          if (!ok) errors.push(`${rel(file)}: ${spec} is not a chat-core host seam (${CHAT_CORE_PUBLIC.join(', ')})`)
        }
      } else if (spec.startsWith('.')) {
        const target = rel(resolve(dirname(file), spec))
        const shared = SHARED.find((s) => target.startsWith(`packages/${s}/`))
        if (shared && !target.startsWith('packages/chat-core/config/')) {
          errors.push(`${rel(file)}: relative import into ${shared} (${spec}); use the package exports`)
        }
      }
    }
  }
}

for (const pkg of SHARED) {
  const dir = join(ROOT, 'packages', pkg)
  for (const file of [...walk(join(dir, 'src')), ...walk(join(dir, 'config'))]) {
    const text = readFileSync(file, 'utf8')
    for (const spec of specifiers(text)) {
      const name = spec.startsWith(SCOPE) ? spec.slice(SCOPE.length).split('/')[0] : null
      if (name && hosts.includes(name)) errors.push(`${rel(file)}: shared package imports host ${spec}`)
    }
    if (isTest(file) || HOST_NAME_ALLOWLIST[rel(file)]) continue
    stripComments(text)
      .split('\n')
      .forEach((line, i) => {
        const name = hostNameIn(line)
        if (name) errors.push(`${rel(file)}:${i + 1}: host name "${name}" in shared code`)
      })
  }
}

for (const host of hosts) {
  for (const file of walk(join(ROOT, 'packages', host, 'src')).filter((f) => !isTest(f))) {
    // Whole text, not per line: a formatter can split the destructure over several lines.
    const text = stripComments(readFileSync(file, 'utf8'))
    for (const m of text.matchAll(/renderMessageExtension\s*:\s*\(\s*\{([^}]*)\}/g)) {
      if (!(/\bstreaming\b/.test(m[1]) && /\bautoApplyScope\b/.test(m[1]))) {
        const line = text.slice(0, m.index).split('\n').length
        errors.push(`${rel(file)}:${line}: renderMessageExtension drops streaming/autoApplyScope; pass the whole block`)
      }
    }
  }
}

const sizes = []
for (const host of hosts) {
  const files = walk(join(ROOT, 'packages', host, 'src')).filter((f) => !isTest(f))
  const loc = files.reduce((n, f) => n + readFileSync(f, 'utf8').split('\n').length, 0)
  const budget = LOC_BUDGET[host] ?? DEFAULT_BUDGET
  sizes.push(`${host.padEnd(16)} ${String(loc).padStart(5)} / ${budget}`)
  if (loc > budget) errors.push(`packages/${host}: ${loc} non-test source lines exceeds the ${budget} budget`)
}

console.log(`host LOC (non-test src) / budget\n  ${sizes.join('\n  ')}`)
for (const e of errors) console.error(e)
if (errors.length) process.exit(1)
console.log('ok  host seams')
