import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

const SECRET_VITE = /^VITE_.*(?:PAT|SECRET|TOKEN|PASSWORD|KEY)/

function assertNoLeakedVites(mode: string, envDir: string = process.cwd()): void {
  const env = loadEnv(mode, envDir, '')
  const optIn = env.ALLOW_POWERBI_SHARED_SECRET_BUILD === '1'
  const leaked = Object.keys(env).filter((key) => SECRET_VITE.test(key) && env[key])
  if (leaked.length && !optIn) {
    throw new Error(
      `Refusing to build with inlinable secret env (${leaked.join(', ')}). ` +
      `Set ALLOW_POWERBI_SHARED_SECRET_BUILD=1 to opt in for a shared-secret private build.`,
    )
  }
}

// `--mode harness` (npm run build:harness, into dist-harness) adds the document Power BI would load the bundle into, so
// the e2e harness can frame the unchanged production bundle in a sandboxed iframe. visual.js and visual.css are identical
// to a production build; host.js is the fake visual host the harness serves (apps/powerbi/e2e/harness/fakeVisualHost.ts).
function harnessDocument(): Plugin {
  return {
    name: 'powerbi-harness-document',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'index.html',
        source: '<!doctype html>\n<html><head><meta charset="utf-8"><title>Snowflake Agent visual (harness)</title>\n' +
          '<link rel="stylesheet" href="visual.css"><style>html,body,#visual{margin:0;width:100%;height:100%}</style></head>\n' +
          '<body><div id="visual"></div><script src="visual.js"></script><script src="host.js"></script></body></html>\n',
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  assertNoLeakedVites(mode)
  return {
    plugins: [react(), ...(mode === 'harness' ? [harnessDocument()] : [])],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      target: 'es2020',
      cssCodeSplit: false,
      lib: { entry: 'src/index.ts', formats: ['iife'], name: 'SnowflakeAgentsPowerBi', fileName: () => 'visual.js', cssFileName: 'visual' },
      rollupOptions: { output: { inlineDynamicImports: true } },
      assetsInlineLimit: () => true,
    },
    test: {
      environment: 'happy-dom',
      setupFiles: ['src/test-setup.ts'],
      include: ['src/**/*.{test,spec}.{ts,tsx}', 'scripts/**/*.test.mjs'],
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json-summary'],
        include: ['src/**/*.{ts,tsx}'],
        exclude: [
          'src/**/*.test.{ts,tsx}',
          'src/test/**',
          'src/test-setup.ts',
          'src/index.ts',
          'src/vite-env.d.ts',
          'src/host/shellAdapter.ts',
        ],
        thresholds: { lines: 80, branches: 70 },
      },
    },
  }
})
