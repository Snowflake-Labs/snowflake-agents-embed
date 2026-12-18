// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Builds the edge asset directory (dist/) from the two builds it serves:
//   dist/embed/**  <- packages/web-sdk/dist        (the iframe SPA, Vite base /embed/)
//   dist/sdk.*     <- packages/web-sdk-client/dist (the script-tag SDK)
// Fails if either build is missing, so a deploy never ships a half-empty edge.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = join(here, '..')
const spa = join(pkg, '../web-sdk/dist')
const client = join(pkg, '../web-sdk-client/dist')
const out = join(pkg, 'dist')
const SDK = ['sdk.js', 'sdk.js.map', 'sdk.mjs', 'sdk.mjs.map']

const missing = [
  ...(existsSync(join(spa, 'index.html')) ? [] : ['packages/web-sdk/dist/index.html (npm run build -w packages/web-sdk)']),
  ...SDK.filter((f) => !existsSync(join(client, f))).map((f) => `packages/web-sdk-client/dist/${f} (npm run build -w packages/web-sdk-client)`),
]
if (missing.length) {
  console.error(`assemble-assets: missing build output:\n  ${missing.join('\n  ')}`)
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(spa, join(out, 'embed'), { recursive: true })
for (const f of SDK) cpSync(join(client, f), join(out, f))
console.log(`assemble-assets: wrote ${out}`)
