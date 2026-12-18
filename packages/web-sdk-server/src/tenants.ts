// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// WEB_SDK_TENANTS: {"acme":{"role":"ACME_R","agents":["DB.S.A"],"origins":["https://acme.example"]}}.
// The edge enforces role and origins at mint time; the server re-derives the tenant from the forwarded
// token and narrows the agent list to the tenant's, so a tenant can never reach another tenant's agents.
import type { AgentEntry } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'

export const TENANT_NAME = /^[a-z0-9_-]{1,64}$/
const ROLE = /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/
const FQN = /^[^.\s]+\.[^.\s]+\.[^.\s]+$/

export interface Tenant {
  role: string
  agents: AgentEntry[]
}

export type Tenants = Record<string, Tenant>

export function parseTenants(raw: string | undefined): Tenants | undefined {
  if (!raw?.trim()) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('WEB_SDK_TENANTS must be JSON: {"<tenant>":{"role":"...","agents":["DB.SCHEMA.AGENT"]}}.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('WEB_SDK_TENANTS must be a JSON object.')
  const out: Tenants = {}
  for (const [name, t] of Object.entries(parsed as Record<string, unknown>)) {
    if (!TENANT_NAME.test(name)) throw new Error(`WEB_SDK_TENANTS: tenant "${name}" must match ${TENANT_NAME}.`)
    const v = (t ?? {}) as { role?: unknown; agents?: unknown }
    if (typeof v.role !== 'string' || !ROLE.test(v.role)) throw new Error(`WEB_SDK_TENANTS.${name}.role must be a Snowflake role name.`)
    if (!Array.isArray(v.agents) || !v.agents.length || !v.agents.every((a) => typeof a === 'string' && FQN.test(a))) {
      throw new Error(`WEB_SDK_TENANTS.${name}.agents must be a non-empty list of DB.SCHEMA.AGENT names.`)
    }
    out[name] = { role: v.role, agents: (v.agents as string[]).map((fqn) => ({ fqn, displayName: fqn })) }
  }
  if (!Object.keys(out).length) throw new Error('WEB_SDK_TENANTS is empty; unset it for single-tenant.')
  return out
}

/** The payload of a compact JWS, unverified. Callers only use it with a token Snowflake verifies on use. */
export function jwtPayload(token: string): Record<string, unknown> | undefined {
  const part = token.split('.')[1]
  if (!part) return undefined
  try {
    const json = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown
    return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function scopes(payload: Record<string, unknown>): string[] {
  const scp = payload.scp ?? payload.scope
  if (Array.isArray(scp)) return scp.filter((s): s is string => typeof s === 'string')
  return typeof scp === 'string' ? scp.split(/\s+/).filter(Boolean) : []
}

/** True when the token's scopes pin the session to exactly the tenant's role. */
export function hasTenantRole(payload: Record<string, unknown>, role: string): boolean {
  return scopes(payload).some((s) => s.toUpperCase() === `SESSION:ROLE:${role.toUpperCase()}`)
}
