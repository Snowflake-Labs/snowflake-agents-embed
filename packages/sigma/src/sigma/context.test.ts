import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CEILING, setCachedCeiling, type AdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { column, createFakeSigma, variable } from '../test/fakeSigmaClient'
import {
  authorWritebackKinds,
  boundControls,
  buildContextPreamble,
  buildFullPreamble,
  effectiveSettings,
  summaryCsv,
  trimToByteBudget,
  writebackPreamble,
} from './context'
import { startBridge, getState, type SigmaConfig } from './state'

const OPEN: AdminCeiling = { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: ['setControl', 'clearControl'] }

let teardown: (() => void) | undefined

function boot(config: SigmaConfig, opts: { vars?: Record<string, ReturnType<typeof variable>>; data?: Record<string, unknown[]> } = {}) {
  teardown?.()
  const withSource = opts.data !== undefined
  const fake = createFakeSigma({ config: withSource ? { source: 'el', ...config } : config })
  for (const [slot, v] of Object.entries(opts.vars ?? {})) fake.setVariableValue(slot, v)
  teardown = startBridge(fake.client)
  if (withSource) {
    fake.setColumns([column('a', 'Region'), column('b', 'Sales', 'number')])
    fake.setData(opts.data!)
  }
  return fake
}

beforeEach(() => setCachedCeiling({ ...OPEN }))
afterEach(() => {
  teardown?.()
  teardown = undefined
  setCachedCeiling({ ...DEFAULT_CEILING })
})

describe('effectiveSettings', () => {
  it('defaults: data on, 25 rows, write-back off, no notes', () => {
    boot({})
    expect(effectiveSettings(getState())).toEqual({ includeData: true, maxRows: 25, writeback: false, notes: '' })
  })

  it('caps rows by the hard max and the admin ceiling, and survives junk', () => {
    boot({ maxRows: '100' })
    expect(effectiveSettings(getState(), { ...OPEN, maxSummaryRows: 40 }).maxRows).toBe(40)
    boot({ maxRows: '5000' })
    expect(effectiveSettings(getState()).maxRows).toBe(100)
    boot({ maxRows: 'lots' })
    expect(effectiveSettings(getState()).maxRows).toBe(25)
  })

  it('turns data sharing off when either the author or the admin says so', () => {
    boot({ includeData: false })
    expect(effectiveSettings(getState()).includeData).toBe(false)
    boot({})
    expect(effectiveSettings(getState(), { ...OPEN, allowSummaryData: false }).includeData).toBe(false)
  })

  it('needs both the author toggle and the admin ceiling for write-back', () => {
    boot({ writeback: true })
    expect(effectiveSettings(getState()).writeback).toBe(true)
    expect(effectiveSettings(getState(), { ...OPEN, allowWriteback: false }).writeback).toBe(false)
    boot({})
    expect(effectiveSettings(getState()).writeback).toBe(false)
  })

  it('trims notes', () => {
    boot({ notes: '  be brief  ' })
    expect(effectiveSettings(getState()).notes).toBe('be brief')
  })
})

describe('boundControls', () => {
  it('lists named variables in slot order with their type and value', () => {
    boot(
      { control1: 'a', control3: 'b' },
      { vars: { control1: variable('Region', 'text', 'West'), control3: variable('Year', 'number', 2024) } },
    )
    expect(boundControls(getState())).toEqual([
      { slot: 'control1', name: 'Region', type: 'text', value: 'West', delivered: true },
      { slot: 'control3', name: 'Year', type: 'number', value: 2024, delivered: true },
    ])
  })
})

describe('boundControls name fallback', () => {
  it('uses the author name and type when Sigma has not delivered the variable', () => {
    boot({ control1: 'a', control1Label: 'Region', control2: 'b', control2Label: 'Order-Date | date-range', control3: 'c', control3Label: 'X | bogus' })
    expect(boundControls(getState())).toEqual([
      { slot: 'control1', name: 'Region', type: 'text', value: undefined, delivered: false },
      { slot: 'control2', name: 'Order-Date', type: 'date-range', value: undefined, delivered: false },
      { slot: 'control3', name: 'X', type: 'text', value: undefined, delivered: false },
    ])
  })

  it('ignores a name for an unbound slot and prefers the delivered variable', () => {
    boot({ control1Label: 'Ghost', control2: 'b', control2Label: 'Old' }, { vars: { control2: variable('Region', 'text', 'West') } })
    expect(boundControls(getState()).map((c) => c.name)).toEqual(['Region'])
  })

  it('lists named controls in the preamble and enables write-back without delivery', () => {
    boot({ control1: 'a', control1Label: 'Region', control2: 'b', writeback: true })
    const out = buildContextPreamble(getState(), OPEN)
    expect(out).toContain('Controls: Region (text, current value unknown).')
    expect(out).toContain('Controls not yet received from Sigma: control2.')
    expect(authorWritebackKinds(getState(), OPEN)).toEqual(['setControl', 'clearControl'])
  })
})

describe('buildContextPreamble', () => {
  it('names configured control slots whose variable Sigma has not delivered', () => {
    boot({ control1: 'a', control2: 'b' }, { vars: { control1: variable('Region', 'text', 'West') } })
    const out = buildContextPreamble(getState(), OPEN)
    expect(out).toContain('Controls: Region (text) = West.')
    expect(out).toContain('Controls not yet received from Sigma: control2.')
  })
})

describe('authorWritebackKinds', () => {
  const vars = { control1: variable('Region', 'text', 'West') }

  it('is empty without bound controls', () => {
    boot({ writeback: true })
    expect(authorWritebackKinds(getState())).toEqual([])
  })

  it('is empty when the author has not enabled write-back', () => {
    boot({ control1: 'a' }, { vars })
    expect(authorWritebackKinds(getState())).toEqual([])
  })

  it('is the ceiling-permitted kinds when enabled with controls', () => {
    boot({ writeback: true, control1: 'a' }, { vars })
    expect(authorWritebackKinds(getState())).toEqual(['setControl', 'clearControl'])
    expect(authorWritebackKinds(getState(), { ...OPEN, writebackKinds: ['clearControl'] })).toEqual(['clearControl'])
    expect(authorWritebackKinds(getState(), { ...OPEN, allowWriteback: false })).toEqual([])
  })
})

describe('summaryCsv', () => {
  it('is empty without columns or rows', () => {
    boot({})
    expect(summaryCsv(getState(), 10)).toBe('')
  })

  it('emits header and rows, escaping commas, quotes and newlines', () => {
    boot({}, { data: { a: ['W,est', 'say "hi"', 'x\ny'], b: [1, 2, 3] } })
    const csv = summaryCsv(getState(), 10)
    expect(csv).toContain('Data rows (3, capped to 10 rows):')
    expect(csv).toContain('Region,Sales')
    expect(csv).toContain('"W,est",1')
    expect(csv).toContain('"say ""hi""",2')
    expect(csv).toContain('"x\ny",3')
  })

  it('marks truncation by row cap with a plus', () => {
    boot({}, { data: { a: ['1', '2', '3'], b: [1, 2, 3] } })
    expect(summaryCsv(getState(), 2)).toMatch(/^Data rows \(2\+, capped to 2 rows\):/)
  })

  it('stays inside the byte budget', () => {
    boot({}, { data: { a: Array.from({ length: 80 }, (_, i) => `row-${i}-${'x'.repeat(40)}`), b: Array.from({ length: 80 }, (_, i) => i) } })
    const csv = summaryCsv(getState(), 80, 512)
    expect(new TextEncoder().encode(csv).length).toBeLessThan(512 + 120)
    expect(csv).toContain('# truncated to 512 bytes')
  })
})

describe('trimToByteBudget', () => {
  it('leaves short text alone and trims long text with a marker', () => {
    expect(trimToByteBudget('abc', 10)).toBe('abc')
    expect(trimToByteBudget('x'.repeat(200), 50)).toMatch(/# truncated to 50 bytes$/)
  })
})

describe('buildContextPreamble', () => {
  it('is empty with nothing to say', () => {
    boot({})
    expect(buildContextPreamble()).toBe('')
  })

  it('describes columns, controls of every value shape, notes and data', () => {
    boot(
      { control1: 'a', control2: 'b', control3: 'c', control4: 'd', control5: 'e', control6: 'f', notes: 'FY ends Jan', includeData: true },
      {
        vars: {
          control1: variable('Region', 'text', 'West'),
          control2: variable('Tags', 'text-list', ['a', 'b']),
          control3: variable('Empty', 'text-list', []),
          control4: variable('Window', 'date-range', { min: '2024-01-01' }),
          control5: variable('Other', 'text', { weird: true }),
          control6: variable('Blank', 'text', ''),
        },
        data: { a: ['West'], b: [10] },
      },
    )
    const out = buildContextPreamble()
    expect(out).toContain('Columns: Region (text); Sales (number).')
    expect(out).toContain('Region (text) = West')
    expect(out).toContain('Tags (text-list) = a, b')
    expect(out).toContain('Empty (text-list) = (none)')
    expect(out).toContain('Window (date-range) = 2024-01-01 to …')
    expect(out).toContain('Other (text) = {"weird":true}')
    expect(out).toContain('Blank (text) = (empty)')
    expect(out).toContain('Notes: FY ends Jan')
    expect(out).toContain('West,10')
  })

  it('reads ranges from defaultValue.min/max as Sigma delivers them, and formats epoch dates', () => {
    const raw = (name: string, defaultValue: Record<string, unknown>) => ({ name, defaultValue }) as unknown as ReturnType<typeof variable>
    boot(
      { control1: 'a', control2: 'b', control3: 'c', control4: 'd' },
      {
        vars: {
          control1: raw('Sales-Amount', { type: 'number-range', min: 2500, max: null }),
          control2: raw('Order-Date', { type: 'date-range', min: Date.UTC(2024, 1, 1), max: Date.UTC(2024, 2, 31) }),
          control3: raw('Unset', { type: 'date-range', min: null, max: null }),
          // The shape Sigma echoes after a date-range write.
          control4: raw('Echoed', { type: 'date-range', min: { type: 'fixed', date: Date.UTC(2024, 1, 1) }, max: { type: 'fixed', date: Date.UTC(2024, 2, 31, 23, 59, 59, 999) } }),
        },
      },
    )
    const out = buildContextPreamble()
    expect(out).toContain('Sales-Amount (number-range) = 2500 to …')
    expect(out).toContain('Order-Date (date-range) = 2024-02-01 to 2024-03-31')
    expect(out).toContain('Unset (date-range) = (empty)')
    expect(out).toContain('Echoed (date-range) = 2024-02-01 to 2024-03-31')
  })

  it('omits data rows when the ceiling forbids them', () => {
    boot({}, { data: { a: ['West'], b: [10] } })
    expect(buildContextPreamble(getState(), { ...OPEN, allowSummaryData: false })).not.toContain('West,10')
  })

  it('caps the field list', () => {
    const fake = createFakeSigma({ config: { source: 'el' } })
    teardown = startBridge(fake.client)
    fake.setColumns(Array.from({ length: 60 }, (_, i) => column(`c${i}`, `Col${i}`)))
    const out = buildContextPreamble()
    expect(out).toContain('Col39')
    expect(out).not.toContain('Col40')
    expect(out).toContain('…')
  })
})

describe('writebackPreamble and buildFullPreamble', () => {
  it('is empty without kinds and names the fence otherwise', () => {
    expect(writebackPreamble([])).toBe('')
    expect(writebackPreamble(['setControl'])).toContain('sigma-action')
    expect(writebackPreamble(['clearControl'])).toContain('clearControl')
  })

  it('appends write-back instructions only when write-back is effective', () => {
    boot({ control1: 'a', writeback: true }, { vars: { control1: variable('Region', 'text', 'West') } })
    expect(buildFullPreamble()).toContain('sigma-action')
    setCachedCeiling({ ...OPEN, allowWriteback: false })
    expect(buildFullPreamble()).not.toContain('sigma-action')
  })
})
