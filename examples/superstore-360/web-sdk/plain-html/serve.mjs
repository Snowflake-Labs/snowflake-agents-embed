// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Serves the plain HTML example on http://localhost:5180 (loopback only).
 *   node serve.mjs          service mode: the page mounts with no token provider
 *   node serve.mjs --jwt    dev-JWT mode: also serves GET /dev/token from ../dev-minter.mjs
 * EDGE_URL (default http://localhost:8080) is the edge the page loads /sdk.js from.
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertDevOnly, createDevMinter } from '../dev-minter.mjs'

const HOST = '127.0.0.1'
const PORT = Number(process.env.PORT ?? 5180)
const EDGE_URL = (process.env.EDGE_URL ?? 'http://localhost:8080').replace(/\/+$/, '')
const jwt = process.argv.includes('--jwt')

assertDevOnly(HOST)
const minter = jwt ? await createDevMinter() : null
const page = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.html'), 'utf8')

createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/dev/token' && minter) {
    minter(req, res).catch((e) => { res.statusCode = 500; res.end(String(e?.message ?? e)) })
    return
  }
  if (path === '/config.json') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ edgeUrl: EDGE_URL, jwt }))
    return
  }
  if (path === '/' || path === '/index.html') {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(page)
    return
  }
  res.statusCode = 404
  res.end()
}).listen(PORT, HOST, () => {
  console.log(`plain-html example on http://localhost:${PORT} (${jwt ? 'dev-JWT' : 'service'} mode, edge ${EDGE_URL})`)
})
