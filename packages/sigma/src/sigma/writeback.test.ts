import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { createFakeSigma, variable, type FakeSigma } from '../test/fakeSigmaClient'
import { getState, startBridge } from './state'
import { REJECTION_GRACE_MS, sigmaRegistration, type SigmaAction } from './writeback'

let teardown: (() => void) | undefined
let fake: FakeSigma

const CONTROLS = {
  control1: variable('Region', 'text', 'West'),
  control2: variable('Tags', 'text-list', ['a']),
  control3: variable('Year', 'number', 2020),
  control4: variable('Active', 'boolean', false),
  control5: variable('Window', 'date-range', { min: null, max: null }),
  control6: variable('Since', 'date', '2024-01-01'),
}

function boot(echo = true) {
  fake = createFakeSigma({
    config: { control1: 'id-1', control2: 'id-2', control3: 'id-3', control4: 'id-4', control5: 'id-5', control6: 'id-6', writeback: true },
  })
  for (const [slot, v] of Object.entries(CONTROLS)) fake.setVariableValue(slot, v)
  fake.echoVariables = echo
  teardown = startBridge(fake.client)
}

const run = (a: Partial<SigmaAction> & { action: SigmaAction['action'] }) => sigmaRegistration.execute(a as SigmaAction)

beforeEach(() => {
  setCachedCeiling({ allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: ['setControl', 'clearControl'] })
  boot()
})
afterEach(() => {
  vi.useRealTimers()
  teardown?.()
  setCachedCeiling({ ...DEFAULT_CEILING })
})

describe('normalize', () => {
  const norm = (raw: Record<string, unknown>, kind = 'setControl') => sigmaRegistration.normalize(raw, kind)

  it('requires a control name', () => {
    expect(norm({})).toMatch(/control/)
    expect(norm({ control: '  ' })).toMatch(/control/)
    expect(norm({ control: 7 })).toMatch(/control/)
  })

  it('keeps value, values, min and max as strings and drops object values', () => {
    expect(norm({ control: ' Region ', value: 5, min: 1, max: 2, values: [1, 'b'] })).toEqual({
      action: 'setControl', control: 'Region', value: '5', min: '1', max: '2', values: ['1', 'b'],
    })
    expect(norm({ control: 'Region', value: { x: 1 } })).toEqual({ action: 'setControl', control: 'Region' })
  })

  it('reads an array value or a scalar values as the list', () => {
    expect(norm({ control: 'Region', value: ['East'] })).toEqual({ action: 'setControl', control: 'Region', values: ['East'] })
    expect(norm({ control: 'Region', values: 'East' })).toEqual({ action: 'setControl', control: 'Region', values: ['East'] })
    expect(norm({ control: 'Region', values: [], value: 'East' })).toEqual({ action: 'setControl', control: 'Region', value: 'East' })
    expect(norm({ control: 'Region', values: [{ x: 1 }, 'West'] })).toEqual({ action: 'setControl', control: 'Region', values: ['West'] })
  })

  it('lifts range bounds from a nested value and from/to or start/end', () => {
    const r = { action: 'setControl', control: 'D', min: '2023-01-01', max: '2023-12-31' }
    expect(norm({ control: 'D', value: { min: '2023-01-01', max: '2023-12-31' } })).toEqual(r)
    expect(norm({ control: 'D', from: '2023-01-01', to: '2023-12-31' })).toEqual(r)
    expect(norm({ control: 'D', value: { start: '2023-01-01', end: '2023-12-31' } })).toEqual(r)
    expect(norm({ control: 'D', values: [null, 5000] })).toEqual({ action: 'setControl', control: 'D', values: ['', '5000'] })
  })

  it('accepts clearControl with only a control', () => {
    expect(norm({ control: 'Region' }, 'clearControl')).toEqual({ action: 'clearControl', control: 'Region' })
  })
})

describe('setControl', () => {
  it('sets a text control, matching the name case-insensitively', async () => {
    const msg = await run({ action: 'setControl', control: 'region', value: 'East' })
    expect(fake.setVariableCalls).toEqual([{ slot: 'control1', id: 'id-1', values: ['East'] }])
    expect(msg).toBe('Set Region to East.')
  })

  it('spreads list values and lists them in the summary', async () => {
    const msg = await run({ action: 'setControl', control: 'Tags', values: ['a', 'b'] })
    expect(fake.setVariableCalls[0]).toEqual({ slot: 'control2', id: 'id-2', values: ['a', 'b'] })
    expect(msg).toBe('Set Tags to a, b.')
  })

  it('wraps a single value for a list control', async () => {
    await run({ action: 'setControl', control: 'Tags', value: 'z' })
    expect(fake.setVariableCalls[0]).toEqual({ slot: 'control2', id: 'id-2', values: ['z'] })
  })

  it('coerces numbers and booleans', async () => {
    await run({ action: 'setControl', control: 'Year', value: '2024' })
    await run({ action: 'setControl', control: 'Active', value: 'true' })
    expect(fake.setVariableCalls.map((c) => c.values)).toEqual([[2024], [true]])
  })

  // Shapes verified against live Sigma: YYYY-MM-DD dates, "" for an open bound (null and ISO timestamps are refused or ignored).
  it('sends a date range as YYYY-MM-DD with "" for a missing end', async () => {
    await run({ action: 'setControl', control: 'Window', min: '2024-01-01' })
    expect(fake.setVariableCalls[0]!.values).toEqual(['2024-01-01', ''])
  })

  it('reads a range given as values [min, max] or a nested value', async () => {
    const runRaw = (raw: Record<string, unknown>) => run(sigmaRegistration.normalize!(raw, 'setControl') as SigmaAction)
    await runRaw({ control: 'Window', values: ['2023-01-01', '2023-12-31'] })
    await runRaw({ control: 'Window', values: [null, '2023-12-31'] })
    await runRaw({ control: 'Window', value: { min: '2023-01-01' } })
    expect(fake.setVariableCalls.map((c) => c.values)).toEqual([['2023-01-01', '2023-12-31'], ['', '2023-12-31'], ['2023-01-01', '']])
  })

  it('sends dates as YYYY-MM-DD', async () => {
    await run({ action: 'setControl', control: 'Since', value: '2024-03-05' })
    expect(fake.setVariableCalls[0]!.values).toEqual(['2024-03-05'])
  })

  it('clears a range control with two open bounds', async () => {
    expect(await run({ action: 'clearControl', control: 'Window' })).toBe('Cleared Window.')
    expect(fake.setVariableCalls[0]!.values).toEqual(['', ''])
  })

  it('rejects a range with no bounds and a scalar with no value', async () => {
    await expect(run({ action: 'setControl', control: 'Window' })).rejects.toThrow(/min and\/or max/)
    await expect(run({ action: 'setControl', control: 'Region' })).rejects.toThrow(/needs a value/)
    expect(fake.setVariableCalls).toEqual([])
  })

  it('does not list the other controls in the error on a miss', async () => {
    const err = await run({ action: 'setControl', control: 'Nope', value: 'x' }).catch((e: Error) => e)
    expect(String(err)).toMatch(/"Nope" is not a control on this plugin\.$/)
    expect(String(err)).not.toMatch(/Region|Available/)
  })

  it('tells the author to add a control when none are bound', async () => {
    teardown?.()
    teardown = startBridge(createFakeSigma().client)
    await expect(run({ action: 'setControl', control: 'Region', value: 'x' })).rejects.toThrow(/Add a control in the editor panel/)
  })

  it('reports when Sigma never confirms the change', async () => {
    teardown?.()
    boot(false)
    vi.useFakeTimers()
    const p = run({ action: 'setControl', control: 'Region', value: 'East' })
    await vi.advanceTimersByTimeAsync(1600)
    await expect(p).resolves.toMatch(/did not confirm/)
  })

  it('fails when the client is gone', async () => {
    teardown?.()
    teardown = undefined
    await expect(run({ action: 'setControl', control: 'Region', value: 'x' })).rejects.toThrow()
  })
})

describe('clearControl', () => {
  it('calls setVariable with no values', async () => {
    const msg = await run({ action: 'clearControl', control: 'Region' })
    expect(fake.setVariableCalls).toEqual([{ slot: 'control1', id: 'id-1', values: [] }])
    expect(msg).toBe('Cleared Region.')
  })
})

describe('registration gating', () => {
  it('exposes the author kinds only when write-back is effective', () => {
    expect(sigmaRegistration.authorKinds?.()).toEqual(['setControl', 'clearControl'])
    setCachedCeiling({ allowSummaryData: true, maxSummaryRows: 500, allowWriteback: false, writebackKinds: [] })
    expect(sigmaRegistration.authorKinds?.()).toEqual([])
  })

  it('auto-applies every kind without a confirm prompt', () => {
    expect(sigmaRegistration.fenceLanguage).toBe('sigma-action')
    expect(sigmaRegistration.autoApplyKinds).toEqual(['setControl', 'clearControl'])
    expect(sigmaRegistration.promptBeforeAuto?.({ action: 'setControl' } as SigmaAction)).toBe(false)
  })
})

describe('undelivered variables', () => {
  it('writes by the bound control ID when Sigma has not delivered the variable', async () => {
    teardown?.()
    vi.useFakeTimers()
    fake = createFakeSigma({ config: { control1: 'ctl-region', control1Label: 'Region', writeback: true } })
    fake.echoVariables = false
    teardown = startBridge(fake.client)
    const p = run({ action: 'setControl', control: 'Region', values: ['South'] }).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.setVariableCalls).toEqual([{ slot: 'control1', id: 'ctl-region', values: ['South'] }])
    expect(String(await p)).toContain('did not confirm')
  })

  it('writes an author-named date-range control as [min, max] by its bound ID', async () => {
    teardown?.()
    vi.useFakeTimers()
    fake = createFakeSigma({ config: { control2: 'ctl-window', control2Label: 'Window | date-range', writeback: true } })
    fake.echoVariables = false
    teardown = startBridge(fake.client)
    const p = run({ action: 'setControl', control: 'window', min: '2024-01-01', max: '2024-03-31' })
    await vi.advanceTimersByTimeAsync(1600)
    await p
    const [call] = fake.setVariableCalls
    expect(call).toMatchObject({ slot: 'control2', id: 'ctl-window' })
    expect(call!.values).toHaveLength(2)
    expect(call!.values[0]).toMatch(/^2024-01-01/)
    expect(call!.values[1]).toMatch(/^2024-03-31/)
  })
})

const SET_EVENT = 'wb:plugin:variable:set'
function sigmaReply(error: unknown, source: Window | null = window) {
  window.dispatchEvent(new MessageEvent('message', { data: { type: SET_EVENT, error }, source }))
}
function rejection(reason: unknown): Event {
  const e = new Event('unhandledrejection', { cancelable: true })
  Object.defineProperty(e, 'reason', { value: reason })
  window.dispatchEvent(e)
  return e
}

describe('Sigma refusing a write', () => {
  let sigmaError: unknown
  beforeEach(() => {
    teardown?.()
    boot(false)
    sigmaError = { message: 'Value is not allowed' }
    const real = fake.client.config.setVariable
    fake.client.config.setVariable = (id: string, ...values: unknown[]) => {
      real(id, ...values)
      setTimeout(() => sigmaReply(sigmaError), 0)
    }
  })

  it('surfaces the error from Sigma reply and swallows only that rejection', async () => {
    await expect(run({ action: 'setControl', control: 'Region', value: 'East' })).rejects.toThrow('Sigma refused the change to Region: Value is not allowed')
    expect(rejection(sigmaError).defaultPrevented).toBe(true)
    expect(rejection(new Error('unrelated page error')).defaultPrevented).toBe(false)
  })

  it('accepts a string error', async () => {
    sigmaError = 'Bad control'
    await expect(run({ action: 'setControl', control: 'Region', value: 'East' })).rejects.toThrow(/: Bad control$/)
  })

  it('ignores a set reply that does not come from the parent frame', async () => {
    vi.useFakeTimers()
    fake.client.config.setVariable = () => { setTimeout(() => sigmaReply({ message: 'spoofed' }, null), 0) }
    const p = run({ action: 'setControl', control: 'Region', value: 'East' })
    await vi.advanceTimersByTimeAsync(1600)
    await expect(p).resolves.toMatch(/did not confirm/)
  })

  it('never swallows an unrelated rejection while a write is in flight', async () => {
    vi.useFakeTimers()
    fake.client.config.setVariable = () => {}
    const p = run({ action: 'setControl', control: 'Region', value: 'East' })
    expect(rejection(new Error('other')).defaultPrevented).toBe(false)
    await vi.advanceTimersByTimeAsync(1600)
    await p
  })

  it('removes its listeners after the write, including when setVariable throws', async () => {
    vi.useFakeTimers()
    const added: Array<[string, unknown]> = []
    const removed: Array<[string, unknown]> = []
    const add = window.addEventListener.bind(window)
    const remove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((t, l, o) => { added.push([t, l]); add(t, l, o) })
    vi.spyOn(window, 'removeEventListener').mockImplementation((t, l, o) => { removed.push([t, l]); remove(t, l, o) })
    fake.client.config.setVariable = () => { throw new Error('SDK exploded') }

    await expect(run({ action: 'setControl', control: 'Region', value: 'East' })).rejects.toThrow('SDK exploded')
    await vi.advanceTimersByTimeAsync(REJECTION_GRACE_MS)
    const mine = added.filter(([t]) => t === 'message' || t === 'unhandledrejection')
    expect(mine.map(([t]) => t).sort()).toEqual(['message', 'unhandledrejection'])
    for (const entry of mine) expect(removed).toContainEqual(entry)
    vi.restoreAllMocks()
  })
})

describe('Sigma accepting a write without echoing it', () => {
  beforeEach(() => {
    teardown?.()
    boot(false)
    vi.useFakeTimers()
    // Like live Sigma after a date-range write: a set reply with no error and no variable update.
    fake.client.config.setVariable = () => { setTimeout(() => sigmaReply(undefined), 0) }
  })

  it('records a date-range write locally so the next preamble carries it', async () => {
    const p = run({ action: 'setControl', control: 'Window', min: '2024-02-01', max: '2024-03-31' })
    await vi.advanceTimersByTimeAsync(1600)
    await expect(p).resolves.toBe('Set Window to 2024-02-01 to 2024-03-31.')
    expect(getState().variables.control5).toEqual({ name: 'Window', defaultValue: { type: 'date-range', min: '2024-02-01', max: '2024-03-31' } })
  })

  it('records a cleared range as open bounds', async () => {
    const p = run({ action: 'clearControl', control: 'Window' })
    await vi.advanceTimersByTimeAsync(1600)
    await expect(p).resolves.toBe('Cleared Window.')
    expect(getState().variables.control5).toEqual({ name: 'Window', defaultValue: { type: 'date-range', min: null, max: null } })
  })

  it('still reports a non-range write Sigma never echoed as unconfirmed', async () => {
    const p = run({ action: 'setControl', control: 'Region', value: 'East' })
    await vi.advanceTimersByTimeAsync(1600)
    await expect(p).resolves.toMatch(/did not confirm/)
  })
})
