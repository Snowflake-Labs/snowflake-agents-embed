// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Teams edge session: the shared codec with the Teams issuer, salt and claim names. These
// constants are the wire format of every live session, so changing any of them signs users out.
import { createEdgeSessionCodec } from '@snowflake-agents-embed/edge-core/edge-session'

export {
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'

const ISSUER = 'agents-embed-teams-edge'

export interface EdgeSessionClaims {
  tid: string
  oid: string
  /** The user's Snowflake OAuth token. Only ever readable by the edge: the session is encrypted. */
  snowflakeToken: string
}

const codec = createEdgeSessionCodec<EdgeSessionClaims>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (c) => ({ tid: c.tid, oid: c.oid, sft: c.snowflakeToken }),
  decode: (p) => {
    if (typeof p.sft !== 'string' || !p.sft) return null
    return { tid: String(p.tid ?? ''), oid: String(p.oid ?? ''), snowflakeToken: p.sft }
  },
})

export const signEdgeSession = codec.sign
export const openEdgeSession = codec.open
