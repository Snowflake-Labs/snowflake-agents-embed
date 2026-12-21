import { defineConfig } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostViteConfig } from '../chat-core/config/vite.base'

const rootDir = dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5174,
  devProxy: ['/api', '/oauth'],
  secretGuard: {
    optInVars: ['ALLOW_LOCAL_PAT_BUILD'],
    hint: 'Remove it: the extension needs no build-time secret; the edge attaches TABLEAU_SHARED_SECRET.',
  },
}, {
  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, 'index.html'),
        config: resolve(rootDir, 'config.html'),
      },
    },
  },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test/**',
        'src/test-setup.ts',
        'src/main.tsx',
        'src/config-main.tsx',
      ],
      thresholds: { lines: 80, branches: 70 },
    },
  },
}))
