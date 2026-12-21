// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Shared Vite/Vitest config for host SPAs. Imported by relative path from each host's
// vite.config.ts (a package-exports import would be externalized and loaded as raw .ts).
import { loadEnv, mergeConfig, type UserConfig } from 'vite'
import react from '@vitejs/plugin-react'

const SECRET_VITE = /^VITE_.*(?:PAT|SECRET|TOKEN|PASSWORD|KEY)/

export interface SecretGuard {
  /** Env vars any of which, set to '1', permit inlining secret-looking VITE_ vars. */
  optInVars: string[]
  /** Also require VITE_AUTH_MODE=local-pat for the opt-in, and refuse a production local-pat build without it. */
  localPatOnly?: boolean
  /** How to opt in, appended to the refusal. */
  hint: string
}

/** Refuse a build that would inline a secret-looking VITE_ var into the public bundle. */
export function assertNoLeakedViteSecrets(mode: string, guard: SecretGuard, envDir: string = process.cwd()): void {
  const env = loadEnv(mode, envDir, '')
  const optIn = guard.optInVars.some((v) => env[v] === '1')
  const isLocalPat = env.VITE_AUTH_MODE === 'local-pat'
  const allowed = optIn && (!guard.localPatOnly || isLocalPat)
  const leaked = Object.keys(env).filter((key) => SECRET_VITE.test(key) && env[key])
  if (leaked.length && !allowed) {
    throw new Error(`Refusing to build with inlinable secret env (${leaked.join(', ')}). ${guard.hint}`)
  }
  if (guard.localPatOnly && mode === 'production' && isLocalPat && !optIn) {
    throw new Error(`Refusing a production local-pat build without ${guard.optInVars.join(' or ')}=1.`)
  }
}

export interface HostViteOptions {
  mode: string
  secretGuard: SecretGuard
  devPort: number
  /** Path prefixes proxied to the local server in `vite dev`. */
  devProxy?: string[]
  devTarget?: string
}

/** Base host config: React, inlined fonts, dev proxy, happy-dom tests. Extend with mergeConfig. */
export function hostViteConfig(opts: HostViteOptions, overrides: UserConfig = {}): UserConfig {
  assertNoLeakedViteSecrets(opts.mode, opts.secretGuard)
  const target = opts.devTarget ?? 'http://localhost:3000'
  const base: UserConfig = {
    plugins: [react()],
    build: {
      // Fonts inline so the shared chat-core stylesheet works under any host CSP.
      assetsInlineLimit: (filePath: string) => (/\.(ttf|woff2?)$/i.test(filePath) ? true : undefined),
    },
    server: {
      port: opts.devPort,
      proxy: Object.fromEntries((opts.devProxy ?? ['/api']).map((p) => [p, target])),
    },
    test: {
      environment: 'happy-dom',
      setupFiles: ['src/test-setup.ts'],
      include: ['src/**/*.{test,spec}.{ts,tsx}'],
    },
  } as UserConfig
  return mergeConfig(base, overrides)
}
