// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The script-tag bundle the edge serves at /sdk.js (UMD, global SnowflakeAgents) and /sdk.mjs.
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'es2020',
    emptyOutDir: false,
    sourcemap: true,
    lib: {
      entry: 'src/sdk.ts',
      name: 'SnowflakeAgents',
      formats: ['umd', 'es'],
      fileName: (format) => (format === 'es' ? 'sdk.mjs' : 'sdk.js'),
    },
  },
})
