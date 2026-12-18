import { describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from './runtime'
import { createWorkerRuntime } from './worker-runtime'

const vpc = { fetch: vi.fn(async () => new Response('vpc')) }

describe('createWorkerRuntime', () => {
  it('uses the default runtime when SPCS_UPSTREAM is unset or public', () => {
    expect(createWorkerRuntime({})).toBe(defaultRuntime)
    expect(createWorkerRuntime({ SPCS_UPSTREAM: 'public' })).toBe(defaultRuntime)
  })

  it('uses the VPC binding in vpc mode and fails closed otherwise', () => {
    const rt = createWorkerRuntime({ SPCS_UPSTREAM: 'vpc', SPCS_VPC: vpc })
    expect(rt.requireBotVerify).toBe(true)
    expect(() => createWorkerRuntime({ SPCS_UPSTREAM: 'vpc' })).toThrow(/SPCS_VPC/)
    expect(() => createWorkerRuntime({ SPCS_UPSTREAM: 'VPC' })).toThrow(/Unknown SPCS_UPSTREAM/)
  })

  it('can disable bot verify for hosts that have no bot path', async () => {
    const rt = createWorkerRuntime({ SPCS_UPSTREAM: 'vpc', SPCS_VPC: vpc }, { requireBotVerify: false })
    expect(rt.requireBotVerify).toBe(false)
    await rt.upstreamFetch(new Request('https://spcs.example/api/x'))
    expect(vpc.fetch).toHaveBeenCalled()
  })
})
