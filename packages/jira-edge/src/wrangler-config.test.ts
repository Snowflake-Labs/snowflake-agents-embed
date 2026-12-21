// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const cfg = JSON.parse(readFileSync(resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
  assets?: unknown
  env: { privatelink: { vars: { SPCS_UPSTREAM: string }; vpc_services: { binding: string }[] } }
}

describe('wrangler config', () => {
  it('serves no assets; the SPA ships inside the Forge app', () => {
    expect(cfg.assets).toBeUndefined()
  })
  it('privatelink reaches SPCS through the SPCS_VPC binding', () => {
    expect(cfg.env.privatelink.vars.SPCS_UPSTREAM).toBe('vpc')
    expect(cfg.env.privatelink.vpc_services[0].binding).toBe('SPCS_VPC')
  })
})
