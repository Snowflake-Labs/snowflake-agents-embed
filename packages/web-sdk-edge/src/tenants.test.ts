// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { parseEdgeTenants, resolveTenant, tenantAllowsOrigin } from './tenants'
import { baseEnv, PARENT } from './test-helpers'

const TENANTS = JSON.stringify({
  acme: { role: 'ACME_R', agents: ['DB.S.A'], origins: [PARENT] },
  globex: { role: 'GLOBEX_R', agents: ['DB.S.B'] },
})
const env = { ...baseEnv, WEB_SDK_TENANTS: TENANTS }

describe('parseEdgeTenants', () => {
  it('is undefined when unset and invalid on bad shapes', () => {
    expect(parseEdgeTenants(undefined)).toBeUndefined()
    expect(parseEdgeTenants(' ')).toBeUndefined()
    for (const raw of ['{', '[]', '{}', '{"A":{"role":"R"}}', '{"a":{"role":"1x"}}', '{"a":{"role":"R","origins":[]}}', '{"a":{"role":"R","origins":["http://x"]}}']) {
      expect(parseEdgeTenants(raw)).toBe('invalid')
    }
  })
  it('normalizes origins', () => {
    expect(parseEdgeTenants(TENANTS)).toEqual({ acme: { role: 'ACME_R', origins: [PARENT] }, globex: { role: 'GLOBEX_R' } })
  })
})

describe('resolveTenant', () => {
  const scp = (role: string) => ({ scp: `session:role:${role}` })
  it('is single-tenant without WEB_SDK_TENANTS', () => {
    expect(resolveTenant({ tenant: 'x' }, PARENT, baseEnv)).toEqual({ ok: true })
  })
  it('needs a known tenant claim, its role scope and an allowed origin', () => {
    expect(resolveTenant({ tenant: 'acme', ...scp('acme_r') }, PARENT, env)).toEqual({ ok: true, tenant: 'acme' })
    expect(resolveTenant({ tenant: 'acme', scope: ['session:role:ACME_R'] }, PARENT, env)).toEqual({ ok: true, tenant: 'acme' })
    expect(resolveTenant({ ...scp('ACME_R') }, PARENT, env)).toEqual({ ok: false, reason: 'forbidden' })
    expect(resolveTenant({ tenant: 'toString', ...scp('ACME_R') }, PARENT, env)).toEqual({ ok: false, reason: 'forbidden' })
    expect(resolveTenant({ tenant: 'acme', ...scp('GLOBEX_R') }, PARENT, env)).toEqual({ ok: false, reason: 'forbidden' })
    expect(resolveTenant({ tenant: 'acme', ...scp('ACME_R') }, 'https://other.example', env)).toEqual({ ok: false, reason: 'forbidden' })
    expect(resolveTenant({ tenant: 'globex', ...scp('GLOBEX_R') }, 'https://other.example', env)).toEqual({ ok: true, tenant: 'globex' })
  })
  it('honours a custom claim name and fails closed on a bad map', () => {
    expect(resolveTenant({ org: 'acme', ...scp('ACME_R') }, PARENT, { ...env, WEB_SDK_TENANT_CLAIM: 'org' })).toEqual({ ok: true, tenant: 'acme' })
    expect(resolveTenant({ tenant: 'acme' }, PARENT, { ...env, WEB_SDK_TENANTS: '{' })).toEqual({ ok: false, reason: 'misconfigured' })
  })
})

describe('tenantAllowsOrigin', () => {
  it('requires no tenant when single-tenant and a listed one otherwise', () => {
    expect(tenantAllowsOrigin(undefined, PARENT, baseEnv)).toBe(true)
    expect(tenantAllowsOrigin('acme', PARENT, baseEnv)).toBe(false)
    expect(tenantAllowsOrigin(undefined, PARENT, env)).toBe(false)
    expect(tenantAllowsOrigin('gone', PARENT, env)).toBe(false)
    expect(tenantAllowsOrigin('acme', 'https://other.example', env)).toBe(false)
    expect(tenantAllowsOrigin('acme', PARENT, env)).toBe(true)
  })
})
