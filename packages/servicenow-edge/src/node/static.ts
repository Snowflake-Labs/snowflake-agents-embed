// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// An AssetFetcher over the assembled asset directory, the Node stand-in for the Worker ASSETS binding.
// A path that resolves (after symlinks) outside the root is a 404.
import { readFile, realpath } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { MIME } from '@snowflake-agents-embed/edge-core/node-app'
import type { AssetFetcher } from '../assets'

export async function dirAssetFetcher(dir: string): Promise<AssetFetcher> {
  const root = await realpath(dir)
  return {
    async fetch(request) {
      const rel = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, '')
      if (rel.includes('\0') || rel.includes('\\')) return new Response(null, { status: 404 })
      try {
        const real = await realpath(join(root, rel))
        if (!real.startsWith(root + sep)) return new Response(null, { status: 404 })
        const body = await readFile(real)
        return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), {
          headers: {
            'Content-Type': MIME[extname(real).toLowerCase()] ?? 'application/octet-stream',
            'Content-Length': String(body.length),
          },
        })
      } catch {
        return new Response(null, { status: 404 })
      }
    },
  }
}
