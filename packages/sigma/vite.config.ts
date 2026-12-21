import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5173,
  devProxy: ['/api', '/oauth'],
  secretGuard: {
    optInVars: ['ALLOW_LOCAL_PAT_BUILD'],
    hint: 'Remove it: the plugin needs no build-time secret; the edge attaches the service PAT.',
  },
}, {
  server: { strictPort: true },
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
      ],
      thresholds: { lines: 80, branches: 70 },
    },
  },
}))
