// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5173,
  secretGuard: {
    optInVars: ['ALLOW_LOCAL_PAT_BUILD'],
    localPatOnly: true,
    hint: 'Set VITE_AUTH_MODE=local-pat and ALLOW_LOCAL_PAT_BUILD=1 to opt in.',
  },
}))
