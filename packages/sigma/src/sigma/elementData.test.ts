import { describe, expect, it } from 'vitest'
import { column } from '../test/fakeSigmaClient'
import { formatCell, rowCount, selectedColumns, tableRows } from './elementData'
import type { SigmaState } from './state'

function stateWith(partial: Partial<SigmaState>): SigmaState {
  return { env: 'viewer', config: {}, columns: [], data: {}, variables: {}, ...partial }
}

const cols = [column('a', 'Region'), column('b', 'Sales', 'number'), column('c', 'When', 'datetime')]

describe('selectedColumns', () => {
  it('returns every column when none are chosen', () => {
    expect(selectedColumns(stateWith({ columns: cols }))).toEqual(cols)
  })

  it('returns the chosen columns in the author order and skips unknown ids', () => {
    const s = stateWith({ columns: cols, config: { columns: ['b', 'zzz', 'a'] } })
    expect(selectedColumns(s).map((c) => c.name)).toEqual(['Sales', 'Region'])
  })
})

describe('rowCount', () => {
  it('is zero without data and the longest column otherwise', () => {
    expect(rowCount(stateWith({}))).toBe(0)
    expect(rowCount(stateWith({ data: { a: [1, 2, 3], b: [1] } }))).toBe(3)
  })

  it('ignores non-array columns', () => {
    expect(rowCount(stateWith({ data: { a: 'x' as unknown as unknown[] } }))).toBe(0)
  })
})

describe('formatCell', () => {
  it('renders null, primitives and objects', () => {
    expect(formatCell(null)).toBe('')
    expect(formatCell(undefined)).toBe('')
    expect(formatCell(5)).toBe('5')
    expect(formatCell(true)).toBe('true')
    expect(formatCell({ a: 1 })).toBe('{"a":1}')
  })

  it('renders datetime epoch milliseconds as ISO and leaves other numbers alone', () => {
    expect(formatCell(0, 'datetime')).toBe('1970-01-01T00:00:00.000Z')
    expect(formatCell(0, 'number')).toBe('0')
    expect(formatCell(Number.NaN, 'datetime')).toBe('NaN')
  })
})

describe('tableRows', () => {
  it('transposes columnar data, honours the limit and fills missing cells', () => {
    const s = stateWith({ columns: cols, data: { a: ['W', 'E', 'N'], b: [1, 2] } })
    expect(tableRows(s, cols.slice(0, 2), 2)).toEqual([['W', '1'], ['E', '2']])
    expect(tableRows(s, cols.slice(0, 2), 10)).toEqual([['W', '1'], ['E', '2'], ['N', '']])
  })
})
