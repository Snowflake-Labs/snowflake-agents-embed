// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// ESM build of the npm entry points. React stays external: only ./react uses it, as a peer.
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'es2020',
    sourcemap: true,
    lib: {
      entry: {
        index: 'src/index.ts',
        element: 'src/element.ts',
        react: 'src/react.tsx',
        protocol: 'src/protocol.ts',
      },
      formats: ['es'],
    },
    rollupOptions: { external: ['react', 'react/jsx-runtime', 'react-dom'] },
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/testkit.ts', 'src/test-setup.ts', 'src/sdk.ts'],
      thresholds: { lines: 85, branches: 75 },
    },
  },
})
