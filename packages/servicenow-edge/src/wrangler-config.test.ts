// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

interface Assets { directory: string; binding: string; run_worker_first: boolean; not_found_handling: string }
const cfg = JSON.parse(readFileSync(resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
  assets: Assets
  env: { privatelink: { assets: Assets; vars: { SPCS_UPSTREAM: string }; vpc_services: { binding: string }[] } }
}

describe('wrangler config', () => {
  it('runs the Worker first, so the asset allowlist always applies, in both envs', () => {
    for (const a of [cfg.assets, cfg.env.privatelink.assets]) {
      expect(a).toMatchObject({ directory: './dist', binding: 'ASSETS', run_worker_first: true, not_found_handling: 'none' })
    }
  })
  it('privatelink reaches SPCS through the SPCS_VPC binding', () => {
    expect(cfg.env.privatelink.vars.SPCS_UPSTREAM).toBe('vpc')
    expect(cfg.env.privatelink.vpc_services[0].binding).toBe('SPCS_VPC')
  })
})
