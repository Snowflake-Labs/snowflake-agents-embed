#!/usr/bin/env node
// Builds packages/salesforce (Vite) and stages its output as the snowflake_agents_ui static resource:
// force-app/main/default/staticresources/snowflake_agents_ui/{agents.js,agents.css}. Output is gitignored.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const dist = join(root, 'packages/salesforce/dist')
const out = join(root, 'apps/salesforce/force-app/main/default/staticresources')
const dir = join(out, 'snowflake_agents_ui')

if (!process.argv.includes('--no-build')) {
  execFileSync('npm', ['run', 'build', '-w', 'packages/salesforce'], { cwd: root, stdio: 'inherit' })
}
const assets = join(dist, 'assets')
if (!existsSync(assets)) throw new Error(`no build output at ${assets}`)
const files = readdirSync(assets)
// The entry is the module script in index.html; other .js files are shared chunks.
const entry = /<script[^>]*src="[^"]*?assets\/([^"]+\.js)"/.exec(readFileSync(join(dist, 'index.html'), 'utf8'))
const js = entry?.[1]
const css = files.find((f) => f.endsWith('.css'))
if (!js || !files.includes(js)) throw new Error('could not find the entry script in dist/index.html')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
// Single-entry bundle: any extra chunks keep their names beside the entry, which is loaded by relative URL.
for (const f of files) cpSync(join(assets, f), join(dir, f === js ? 'agents.js' : f === css ? 'agents.css' : f))
writeFileSync(join(out, 'snowflake_agents_ui.resource-meta.xml'),
  '<?xml version="1.0" encoding="UTF-8"?>\n<StaticResource xmlns="http://soap.sforce.com/2006/04/metadata">\n' +
  '    <cacheControl>Private</cacheControl>\n    <contentType>application/zip</contentType>\n</StaticResource>\n')
console.log(`staged ${files.length} asset(s) in ${dir}${css ? '' : ' (no css)'}`)
