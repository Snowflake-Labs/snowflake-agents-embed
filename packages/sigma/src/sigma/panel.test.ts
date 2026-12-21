import { describe, expect, it } from 'vitest'
import { createFakeSigma } from '../test/fakeSigmaClient'
import { configurePanel, DEFAULT_MAX_ROWS, editorPanelOptions, MAX_ROW_CHOICES } from './panel'
import { CONTROL_SLOTS } from './state'

describe('editor panel', () => {
  const options = editorPanelOptions()
  const named = (n: string) => options.find((o) => 'name' in o && o.name === n) as Record<string, unknown> | undefined

  it('declares unique option names', () => {
    const names = options.map((o) => (o as { name: string }).name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('offers a source element and a multi-select column picker bound to it', () => {
    expect(named('source')).toMatchObject({ type: 'element' })
    expect(named('columns')).toMatchObject({ type: 'column', source: 'source', allowMultiple: true })
  })

  it('offers one variable option per control slot', () => {
    for (const slot of CONTROL_SLOTS) expect(named(slot)).toMatchObject({ type: 'variable' })
  })

  it('offers a name option right after each control for undelivered variables', () => {
    for (const slot of CONTROL_SLOTS) expect(named(`${slot}Label`)).toMatchObject({ type: 'text' })
  })

  it('keeps write-back off by default and data sharing on', () => {
    expect(named('writeback')).toMatchObject({ type: 'toggle', defaultValue: false })
    expect(named('includeData')).toMatchObject({ type: 'toggle', defaultValue: true })
  })

  it('offers row caps with a default that is one of the choices', () => {
    expect(named('maxRows')?.values).toEqual([...MAX_ROW_CHOICES])
    expect(MAX_ROW_CHOICES).toContain(String(DEFAULT_MAX_ROWS))
  })

  it('configurePanel hands the options to the SDK', () => {
    const fake = createFakeSigma()
    configurePanel(fake.client)
    expect(fake.panel).toEqual(options)
  })
})
