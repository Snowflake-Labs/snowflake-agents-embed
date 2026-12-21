import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { API_LIMIT, WEBHOOK_LIMIT } from './proxy'

interface Env {
  assets: { run_worker_first: unknown }
  kv_namespaces: { binding: string }[]
  ratelimits: { name: string; simple: { limit: number; period: number } }[]
}
const cfg = JSON.parse(readFileSync(resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as Env & {
  env: { privatelink: Env & { vars: Record<string, string>; vpc_services: { binding: string }[] } }
}

describe('wrangler config', () => {
  it('routes every request through the Worker so static assets get the security headers', () => {
    expect(cfg.assets.run_worker_first).toBe(true)
    expect(cfg.env.privatelink.assets.run_worker_first).toBe(true)
  })

  it('binds the BOT_LINKS store in both envs', () => {
    expect(cfg.kv_namespaces.map((k) => k.binding)).toEqual(['BOT_LINKS'])
    expect(cfg.env.privatelink.kv_namespaces.map((k) => k.binding)).toEqual(['BOT_LINKS'])
  })

  it('binds rate limits that match the in-memory fallback in both envs', () => {
    for (const rl of [cfg.ratelimits, cfg.env.privatelink.ratelimits]) {
      expect(rl.map((r) => [r.name, r.simple])).toEqual([
        ['RATE_LIMIT_WEBHOOK', { limit: WEBHOOK_LIMIT.max, period: WEBHOOK_LIMIT.windowMs / 1000 }],
        ['RATE_LIMIT_API', { limit: API_LIMIT.max, period: API_LIMIT.windowMs / 1000 }],
      ])
    }
  })

  it('reaches SPCS through the VPC binding in privatelink', () => {
    expect(cfg.env.privatelink.vars.SPCS_UPSTREAM).toBe('vpc')
    expect(cfg.env.privatelink.vpc_services.map((v) => v.binding)).toEqual(['SPCS_VPC'])
  })
})
