import { defineConfig } from 'vite'
import { hostViteConfig } from '../chat-core/config/vite.base'

export default defineConfig(({ mode }) => hostViteConfig({
  mode,
  devPort: 5179,
  devTarget: process.env.JIRA_DEV_SERVER_URL,
  devProxy: ['/api', '/session'],
  secretGuard: {
    optInVars: ['ALLOW_LOCAL_PAT_BUILD'],
    hint: 'Remove it: the page needs no build-time secret; the edge attaches every credential.',
  },
}, {
  // Loaded by relative URL from the Forge CDN (a Custom UI resource), so assets must not assume a root path.
  base: './',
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
