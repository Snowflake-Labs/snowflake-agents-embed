import { describe, expect, it } from 'vitest'
import { coerceParameterValue } from './coerce.js'

const list = { name: 'Sort by', dataType: 'string', allowableValues: { type: 'list', allowableValues: [{ value: 'Sales', formattedValue: 'Sales' }, { value: 'Profit', formattedValue: 'Profit' }] } }

describe('coerceParameterValue', () => {
  it('coerces formatted numbers, percentages and list values', () => {
    expect(coerceParameterValue({ name: 'Base', dataType: 'int', allowableValues: { type: 'all' } }, '£60,000')).toBe(60000)
    expect(coerceParameterValue({ name: 'Churn', dataType: 'float', allowableValues: { type: 'range', minValue: { value: 0 }, maxValue: { value: 1 } } }, '7%')).toBe(0.07)
    expect(coerceParameterValue(list, 'profit')).toBe('Profit')
    expect(() => coerceParameterValue(list, 'Margin')).toThrow(/not an allowed value/)
  })

  it('enforces bounds and steps reported as strings', () => {
    const quota = { name: 'New Quota', dataType: 'int', allowableValues: { type: 'range', minValue: { value: '100000' }, stepSize: 25000 } }
    expect(() => coerceParameterValue(quota, '£60,000')).toThrow(/at least/)
    expect(() => coerceParameterValue(quota, '110000')).toThrow(/steps of 25000 from 100000; the nearest allowed value is 100000/)
    expect(coerceParameterValue(quota, '150,000')).toBe(150000)
    expect(() => coerceParameterValue({ name: 'C', dataType: 'float', allowableValues: { type: 'range', maxValue: { value: 1 } } }, '2')).toThrow(/at most/)
    expect(() => coerceParameterValue({ name: 'N', dataType: 'int' }, 'abc')).toThrow(/needs a number/)
  })

  it('handles booleans and ISO dates', () => {
    expect(coerceParameterValue({ name: 'B', dataType: 'bool' }, 'Yes')).toBe(true)
    expect(coerceParameterValue({ name: 'D', dataType: 'date' }, '2021-01-02')).toEqual(new Date('2021-01-02T00:00:00Z'))
    expect(coerceParameterValue({ name: 'S', dataType: 'string' }, 'x')).toBe('x')
  })
})
