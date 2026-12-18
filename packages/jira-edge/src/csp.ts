// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { buildSecurityHeaders } from '@snowflake-agents-embed/edge-core/security-headers'

// The edge serves no pages (the SPA ships inside the Forge app); nothing may frame it or run script from it.
export function jiraCsp(): Record<string, string> {
  return buildSecurityHeaders({ frameAncestors: "'none'" })
}
