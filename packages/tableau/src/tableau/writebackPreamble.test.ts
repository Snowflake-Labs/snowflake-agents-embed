import { describe, expect, it } from 'vitest'
import { writebackPreamble } from './context.js'

describe('writebackPreamble', () => {
  it('is empty with no allowed kinds', () => {
    expect(writebackPreamble([])).toBe('')
  })

  it('requires a tableau-action fence and only advertises allowed kinds', () => {
    const text = writebackPreamble(['applyFilter'], ['Sales'])
    expect(text).toContain('```tableau-action')
    expect(text).toContain('applyFilter —')
    expect(text).not.toContain('changeParameter —')
    expect(text).toContain('Sales')
  })
})
