// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The UI5 bridge has one source: apps/sap/abap/ui5/webapp. This copies the shared modules into the Work Zone plugin and card
// (generated, untracked) so a fix lands on every surface. Run by mta.yaml's before-all step.
//   node apps/sap/btp/sync-bridge.mjs [--check]
//   --check  exit 1 if a generated copy is missing or differs (CI), without writing
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '../abap/ui5/webapp')

/** [source file, target dir, target name, text transform] */
const COPIES = [
  ['Bridge.js', 'plugin/webapp'], ['Panel.js', 'plugin/webapp'], ['Shell.js', 'plugin/webapp'], ['HeaderButton.js', 'plugin/webapp'],
  ['css/style.css', 'plugin/webapp/css'], ['img/snowflake.png', 'plugin/webapp/img'],
  ['Bridge.js', 'card/webapp'], ['Shell.js', 'card/webapp'], ['css/style.css', 'card/webapp/css'],
  // The section control imports its siblings one level up; in the card they sit beside it.
  ['section/ChatSection.js', 'card/webapp', (t) => t.replace('"../Bridge"', '"./Bridge"').replace('"../Shell"', '"./Shell"')],
]

const check = process.argv.includes('--check')
let bad = 0
for (const [file, dir, transform] of COPIES) {
  const from = join(src, file)
  const to = join(here, dir, file.split('/').pop())
  const binary = file.endsWith('.png')
  const want = binary ? readFileSync(from) : (transform ?? ((t) => t))(readFileSync(from, 'utf8'))
  if (check) {
    const have = existsSync(to) ? readFileSync(to, binary ? undefined : 'utf8') : null
    if (have === null || (binary ? !Buffer.from(have).equals(want) : have !== want)) { console.error(`out of sync: ${dir}/${file.split('/').pop()}`); bad++ }
    continue
  }
  mkdirSync(dirname(to), { recursive: true })
  if (binary) cpSync(from, to)
  else writeFileSync(to, want)
}
if (check && bad) process.exit(1)
console.log(check ? 'in sync' : `synced ${COPIES.length} files`)
