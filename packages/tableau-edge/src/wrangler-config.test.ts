import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const cfg = JSON.parse(readFileSync(resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
  assets: { run_worker_first: unknown }
  env: { privatelink: { assets: { run_worker_first: unknown } } }
}

describe('wrangler assets', () => {
  // Static assets served outside the Worker would skip withCsp(), leaving the iframed HTML without frame-ancestors.
  it('routes every request through the Worker so the SPA gets the CSP', () => {
    expect(cfg.assets.run_worker_first).toBe(true)
    expect(cfg.env.privatelink.assets.run_worker_first).toBe(true)
  })
})
