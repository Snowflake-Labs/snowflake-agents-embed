import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5178,
  devTarget: process.env.SERVICENOW_DEV_EDGE_URL ?? 'http://localhost:8787',
  devProxy: ['/api', '/session', '/oauth'],
  secretGuard: {
    optInVars: [],
    hint: 'Remove it: the embed needs no build-time secret; the edge attaches every credential.',
  },
}, {
  // The edge serves this build at /embed/.
  base: '/embed/',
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
