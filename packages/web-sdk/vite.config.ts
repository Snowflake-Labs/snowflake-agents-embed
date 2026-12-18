// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5177,
  devTarget: process.env.WEB_SDK_DEV_EDGE_URL ?? 'http://localhost:8787',
  devProxy: ['/api', '/session'],
  secretGuard: {
    optInVars: [],
    hint: 'Remove it: the embed needs no build-time secret; the edge attaches every credential.',
  },
}, {
  // The edge serves this build at /embed/.
  base: '/embed/',
  // Read the protocol module from the client's src/ so the SPA needs no client build. An alias, not
  // the "source" condition, which would also pull in dependencies' untranspiled sources.
  resolve: {
    alias: { '@snowflake-agents/web-sdk/protocol': fileURLToPath(new URL('../web-sdk-client/src/protocol.ts', import.meta.url)) },
  },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/test-setup.ts', 'src/main.tsx'],
      thresholds: { lines: 80, branches: 70 },
    },
  },
}))
