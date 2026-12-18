// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { buildSecurityHeaders } from '@snowflake-agents-embed/edge-core/security-headers'

// The edge serves no pages; nothing may frame it or run script from it.
export function salesforceCsp(): Record<string, string> {
  return buildSecurityHeaders({ frameAncestors: "'none'" })
}
