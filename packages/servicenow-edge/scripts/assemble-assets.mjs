// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Builds the edge asset directory (dist/) from the build it serves:
//   dist/embed/**  <- packages/servicenow/dist (the iframe SPA, Vite base /embed/)
// Fails if the build is missing, so a deploy never ships an empty edge.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = join(here, '..')
const spa = join(pkg, '../servicenow/dist')
const out = join(pkg, 'dist')

if (!existsSync(join(spa, 'index.html'))) {
  console.error('assemble-assets: missing build output:\n  packages/servicenow/dist/index.html (npm run build -w packages/servicenow)')
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(spa, join(out, 'embed'), { recursive: true })
console.log(`assemble-assets: wrote ${out}`)
