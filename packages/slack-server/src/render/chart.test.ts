// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { CHART_FONT, chartSpec, renderChartPng } from './chart.js'

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]

describe('chartSpec', () => {
  it('defaults the font to an installed family and keeps a spec font', () => {
    expect((chartSpec({ mark: 'bar' }).config as { font: string }).font).toBe(CHART_FONT)
    const own = chartSpec({ mark: 'bar', config: { font: 'Inter', axis: { grid: false } } }).config
    expect(own).toEqual({ font: 'Inter', axis: { grid: false } })
    expect(chartSpec({ width: 300 })).toMatchObject({ width: 300, height: 360, background: 'white' })
  })
})

describe('renderChartPng', () => {
  it('renders an inline-data bar chart to PNG', async () => {
    const r = await renderChartPng({
      title: { text: 'Sales' },
      data: { values: [{ a: 'x', b: 1 }, { a: 'y', b: 2 }] },
      mark: 'bar',
      encoding: { x: { field: 'a', type: 'nominal' }, y: { field: 'b', type: 'quantitative' } },
    } as never)
    expect(r).toBeDefined()
    expect([...r!.png.slice(0, 4)]).toEqual(PNG_MAGIC)
    expect(r!.title).toBe('Sales')
  }, 20_000)

  it('reads a string title and tolerates none', async () => {
    const base = { data: { values: [{ a: 1 }] }, mark: 'point', encoding: { x: { field: 'a', type: 'quantitative' } } }
    expect((await renderChartPng({ ...base, title: 'T' } as never))!.title).toBe('T')
    expect((await renderChartPng(base as never))!.title).toBeUndefined()
  }, 20_000)

  it('returns undefined for a non-object or an unrenderable spec', async () => {
    expect(await renderChartPng(null as never)).toBeUndefined()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await renderChartPng({ mark: 'nope' } as never)).toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
