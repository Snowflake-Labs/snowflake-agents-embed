// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Power BI edge session: an encrypted handle the visual sends as X-Edge-Session on /api.
// The Snowflake token rides inside it and is only ever readable by the edge.
import { createEdgeSessionCodec } from '@snowflake-agents-embed/edge-core/edge-session'

export {
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'

export const POWERBI_EDGE_SESSION_ISSUER = 'agents-embed-powerbi-edge'

export interface PowerBiSessionClaims {
  tid: string
  oid: string
  snowflakeToken: string
}

function makeCodec(issuer: string) {
  return createEdgeSessionCodec<PowerBiSessionClaims>({
    issuer,
    salt: issuer,
    info: 'edge-session/v1',
    encode: (c) => ({ tid: c.tid, oid: c.oid, sft: c.snowflakeToken }),
    decode: (p) => {
      if (typeof p.sft !== 'string' || !p.sft) return null
      return { tid: String(p.tid ?? ''), oid: String(p.oid ?? ''), snowflakeToken: p.sft }
    },
  })
}

const codec = makeCodec(POWERBI_EDGE_SESSION_ISSUER)
// Gateway sessions use their own issuer and salt, so a session minted by one flow is never
// accepted as proof of the other.
export const POWERBI_GATEWAY_SESSION_ISSUER = 'agents-embed-powerbi-gateway'
const gatewayCodec = makeCodec(POWERBI_GATEWAY_SESSION_ISSUER)

export const signPowerBiSession = codec.sign
export const openPowerBiSession = codec.open
export const signGatewaySession = gatewayCodec.sign
export const openGatewaySession = gatewayCodec.open
