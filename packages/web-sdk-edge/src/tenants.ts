// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// WEB_SDK_TENANTS at the edge: {"acme":{"role":"ACME_R","agents":[...],"origins":["https://acme.example"]}}.
// The edge checks the verified token's tenant claim, its session:role scope and the tenant's origins at
// mint and on every call; web-sdk-server re-derives the tenant and applies the agent list.
import { normalizeOrigin } from '@snowflake-agents-embed/edge-core/api-proxy'
import type { JWTPayload } from 'jose'
import type { WebSdkEdgeEnv } from './origin'

const TENANT_NAME = /^[a-z0-9_-]{1,64}$/
const ROLE = /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/

export interface EdgeTenant {
  role: string
  /** Narrows ALLOWED_EMBED_ORIGINS for this tenant; undefined means the global list. */
  origins?: string[]
}

type Parsed = Record<string, EdgeTenant> | undefined | 'invalid'
let cache: { raw: string; parsed: Parsed } | undefined

export function parseEdgeTenants(raw: string | undefined): Parsed {
  if (!raw?.trim()) return undefined
  if (cache?.raw === raw) return cache.parsed
  const parsed = parse(raw)
  cache = { raw, parsed }
  return parsed
}

function parse(raw: string): Parsed {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return 'invalid'
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid'
  const out: Record<string, EdgeTenant> = {}
  for (const [name, t] of Object.entries(value as Record<string, unknown>)) {
    const v = (t ?? {}) as { role?: unknown; origins?: unknown }
    if (!TENANT_NAME.test(name) || typeof v.role !== 'string' || !ROLE.test(v.role)) return 'invalid'
    let origins: string[] | undefined
    if (v.origins !== undefined) {
      if (!Array.isArray(v.origins) || !v.origins.length) return 'invalid'
      origins = v.origins.map((o) => (typeof o === 'string' ? normalizeOrigin(o.trim()) : null)).filter((o): o is string => !!o)
      if (origins.length !== v.origins.length) return 'invalid'
    }
    out[name] = { role: v.role, ...(origins ? { origins } : {}) }
  }
  return Object.keys(out).length ? out : 'invalid'
}

export function tenantClaim(env: Pick<WebSdkEdgeEnv, 'WEB_SDK_TENANT_CLAIM'>): string {
  return env.WEB_SDK_TENANT_CLAIM?.trim() || 'tenant'
}

function scopes(payload: JWTPayload): string[] {
  const scp = payload.scp ?? payload.scope
  if (Array.isArray(scp)) return scp.filter((s): s is string => typeof s === 'string')
  return typeof scp === 'string' ? scp.split(/\s+/).filter(Boolean) : []
}

export type TenantVerdict = { ok: true; tenant?: string } | { ok: false; reason: 'misconfigured' | 'forbidden' }

/** Resolves the tenant of a verified token for `parentOrigin`. Single-tenant when WEB_SDK_TENANTS is unset. */
export function resolveTenant(payload: JWTPayload, parentOrigin: string, env: WebSdkEdgeEnv): TenantVerdict {
  const tenants = parseEdgeTenants(env.WEB_SDK_TENANTS)
  if (tenants === undefined) return { ok: true }
  if (tenants === 'invalid') return { ok: false, reason: 'misconfigured' }
  const name = payload[tenantClaim(env)]
  if (typeof name !== 'string' || !Object.hasOwn(tenants, name)) return { ok: false, reason: 'forbidden' }
  const tenant = tenants[name]
  const role = `SESSION:ROLE:${tenant.role.toUpperCase()}`
  if (!scopes(payload).some((s) => s.toUpperCase() === role)) return { ok: false, reason: 'forbidden' }
  if (!tenantAllowsOrigin(name, parentOrigin, env)) return { ok: false, reason: 'forbidden' }
  return { ok: true, tenant: name }
}

/** Re-checked on every proxied call so editing a tenant's origins ends its other-origin sessions. */
export function tenantAllowsOrigin(name: string | undefined, parentOrigin: string, env: WebSdkEdgeEnv): boolean {
  const tenants = parseEdgeTenants(env.WEB_SDK_TENANTS)
  if (tenants === undefined) return name === undefined
  if (tenants === 'invalid' || name === undefined || !Object.hasOwn(tenants, name)) return false
  const origins = tenants[name].origins
  return !origins || origins.includes(parentOrigin)
}
