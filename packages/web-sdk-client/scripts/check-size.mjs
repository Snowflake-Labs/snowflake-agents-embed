#!/usr/bin/env node
// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Gzipped size budget for the built client. Run after `npm run build`.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
// file -> gzipped KB. Shared chunks count once per entry that pulls them in.
const BUDGET = { 'index.js': 6, 'element.js': 7, 'react.js': 8, 'sdk.js': 8 }

const chunkOf = (file) => readFileSync(join(DIST, file), 'utf8')
function withImports(file, seen = new Set()) {
  if (seen.has(file)) return ''
  seen.add(file)
  const src = chunkOf(file)
  const deps = [...src.matchAll(/from\s*["']\.\/([^"']+)["']/g)].map((m) => m[1])
  return src + deps.map((d) => withImports(d, seen)).join('')
}

let failed = false
for (const [file, kb] of Object.entries(BUDGET)) {
  const size = gzipSync(withImports(file)).length / 1024
  const ok = size <= kb
  failed ||= !ok
  console.log(`${ok ? 'ok ' : 'BAD'} ${file.padEnd(12)} ${size.toFixed(2)} KB gz / ${kb} KB`)
}
if (failed) process.exit(1)
