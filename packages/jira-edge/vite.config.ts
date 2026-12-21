import { defineConfig } from 'vite'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/node/server.ts'],
      thresholds: { lines: 80, branches: 80 },
    },
  },
})
