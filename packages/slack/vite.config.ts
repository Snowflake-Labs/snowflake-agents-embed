import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5177,
  devTarget: process.env.SLACK_DEV_SERVER_URL,
  devProxy: ['/api', '/link', '/session'],
  secretGuard: {
    optInVars: ['ALLOW_LOCAL_PAT_BUILD'],
    hint: 'Remove it: the web chat needs no build-time secret; the edge attaches every credential.',
  },
}, {
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-setup.ts', 'src/main.tsx'],
      thresholds: { lines: 80, branches: 70 },
    },
  },
}))
