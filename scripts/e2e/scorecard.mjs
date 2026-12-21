#!/usr/bin/env node
// Merges e2e/results/scorecard.<host>.<mode>.json into a feature x host:mode table.
// Writes e2e/results/summary.md and appends to $GITHUB_STEP_SUMMARY when set. Exits 1 if any cell is FAIL.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const dir = resolve(root, process.argv[2] ?? 'e2e/results')
if (!existsSync(dir)) {
  console.error(`no results directory: ${dir}`)
  process.exit(0)
}
const cols = readdirSync(dir)
  .filter((f) => /^scorecard\..+\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8')))
if (cols.length === 0) {
  console.error('no scorecard.*.json files found')
  process.exit(0)
}
const num = (id) => Number(id.slice(1))
const ids = [...new Set(cols.flatMap((c) => Object.keys(c.features)))].sort((a, b) => a[0].localeCompare(b[0]) || num(a) - num(b))
const heads = cols.map((c) => `${c.host}:${c.mode}`)
const lines = [
  `# E2E feature scorecard (${new Date().toISOString()})`,
  '',
  `| feature | ${heads.join(' | ')} |`,
  `|---|${heads.map(() => '---').join('|')}|`,
  ...ids.map((id) => `| ${id} | ${cols.map((c) => c.features[id] ?? '-').join(' | ')} |`),
  '',
]
const md = lines.join('\n')
mkdirSync(dir, { recursive: true })
writeFileSync(resolve(dir, 'summary.md'), md)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
console.log(md)
process.exit(cols.some((c) => Object.values(c.features).includes('FAIL')) ? 1 : 0)
