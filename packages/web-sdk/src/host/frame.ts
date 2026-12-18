// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Who framed this page. ancestorOrigins is set by the browser and wins; Firefox lacks it, so the
// SDK's ?po= is the fallback. A forged po gains nothing: CSP frame-ancestors limits who can frame
// the page, the nonce must match the SDK's, and the edge refuses to mint for an unlisted origin.
import { NONCE, parseEdgeOrigin } from '@snowflake-agents/web-sdk/protocol'

export interface FrameParams {
  parentOrigin: string | null
  nonce: string | null
}

type FrameLocation = Pick<Location, 'search' | 'hash'> & { ancestorOrigins?: { length: number; [i: number]: string } }

export function readFrameParams(loc: FrameLocation = window.location, framed = window.parent !== window): FrameParams {
  if (!framed) return { parentOrigin: null, nonce: null }
  const ancestor = loc.ancestorOrigins && loc.ancestorOrigins.length > 0 ? loc.ancestorOrigins[0] : undefined
  const claimed = new URLSearchParams(loc.search).get('po') ?? undefined
  const raw = ancestor ?? claimed
  const parentOrigin = raw ? parseEdgeOrigin(raw) : null
  const n = new URLSearchParams(loc.hash.replace(/^#/, '')).get('n')
  return { parentOrigin, nonce: n && NONCE.test(n) ? n : null }
}
