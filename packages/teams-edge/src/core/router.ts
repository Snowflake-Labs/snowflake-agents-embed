// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Teams edge routes on the shared router. A null result means "not an edge route": the
// host serves the tab's static assets instead.

import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import { handleApi, type ApiEnv } from './api-proxy'
import { handleExchange, type ExchangeEnv } from './exchange'
import { handleLink, type LinkEnv } from './link'

export type EdgeEnv = ApiEnv & ExchangeEnv & LinkEnv
export { canonicalizePath, isApiPath, isDeniedTokenApiPath } from '@snowflake-agents-embed/edge-core/path'

export const route = createRoute<EdgeEnv>({
  handleApi,
  postRoutes: {
    '/token/exchange': handleExchange,
    '/token/link': handleLink,
  },
})
