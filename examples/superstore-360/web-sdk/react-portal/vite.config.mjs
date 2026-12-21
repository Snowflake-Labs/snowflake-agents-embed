// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import { devMinter } from '../dev-minter.mjs'

// localhost only: the dev minter refuses any other bind, and the local edge admits only localhost parents.
// The minter runs only in JWT mode (VITE_DEV_JWT=1); service mode needs no token.
export default defineConfig(({ mode }) => ({
  plugins: loadEnv(mode, process.cwd(), 'VITE_').VITE_DEV_JWT === '1' ? [devMinter()] : [],
  resolve: { dedupe: ['react', 'react-dom'] },
  // The 10,000-row orders CSV is inlined into the bundle; fine for a demo.
  build: { chunkSizeWarningLimit: 3000 },
  server: {
    host: 'localhost',
    port: 5181,
    strictPort: true,
    // The orders CSV lives in examples/superstore-360/data, and the SDK may resolve to packages/ in this repo.
    fs: { allow: [fileURLToPath(new URL('../../../..', import.meta.url))] },
  },
}))
