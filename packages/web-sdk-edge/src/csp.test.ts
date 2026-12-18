// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { frameAncestors, webSdkCsp } from './csp'
import { baseEnv, EDGE, PARENT } from './test-helpers'

const csp = (path: string, env: Record<string, string> = baseEnv) =>
  webSdkCsp(new Request(`${EDGE}${path}`), env as never)['Content-Security-Policy']

describe('webSdkCsp', () => {
  it('lets the allow-listed parents frame /embed/ only', () => {
    expect(csp('/embed/')).toContain(`frame-ancestors ${PARENT};`)
    expect(csp('/embed')).toContain(`frame-ancestors ${PARENT};`)
    for (const p of ['/', '/sdk.js', '/api/config', '/embedded', '/session/info']) expect(csp(p)).toContain("frame-ancestors 'none'")
  })
  it("is 'none' with no origins and adds localhost only on the dev flag", () => {
    expect(frameAncestors({ ...baseEnv, ALLOWED_EMBED_ORIGINS: '' } as never)).toBe("'none'")
    expect(frameAncestors({ ...baseEnv, WEB_SDK_ALLOW_LOCALHOST_ORIGIN: '1' } as never)).toBe(
      `${PARENT} http://localhost:* http://127.0.0.1:*`,
    )
  })
  it('never lets a crafted origin inject a directive', () => {
    expect(csp('/embed/', { ...baseEnv, ALLOWED_EMBED_ORIGINS: `${PARENT}; script-src *` })).not.toContain('script-src *')
  })
})
