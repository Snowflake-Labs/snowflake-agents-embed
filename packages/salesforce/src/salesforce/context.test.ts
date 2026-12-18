import { describe, it, expect, beforeEach } from 'vitest'
import { applyInit, resetContext, buildContextPreamble, writebackPreamble, sanitize, MAX_FIELDS, MAX_PREAMBLE_CHARS, MAX_VALUE_CHARS, getSettings } from './context.js'

beforeEach(() => resetContext())

const init = (fields: Record<string, string | number | boolean | null>) => ({
  context: { objectApiName: 'Account', recordId: '001000000000001AAA', recordName: 'Acme', fields },
  user: { name: 'Ada', locale: 'en-US' },
  settings: { allowWriteback: false, writebackKinds: [] },
})

describe('context', () => {
  it('has no preamble before init or without a record', () => {
    expect(buildContextPreamble()).toBeUndefined()
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] } })
    expect(buildContextPreamble()).toBeUndefined()
  })

  it('describes the record', () => {
    applyInit(init({ Industry: 'Retail' }))
    const p = buildContextPreamble()!
    expect(p).toContain('[Salesforce context]')
    expect(p).toContain('Account')
    expect(p).toContain('Industry')
  })

  it('caps field count, value length and total size', () => {
    const fields: Record<string, string> = {}
    for (let i = 0; i < MAX_FIELDS + 20; i++) fields[`F${i}__c`] = 'x'.repeat(MAX_VALUE_CHARS * 3)
    applyInit(init(fields))
    const p = buildContextPreamble()!
    expect(p.length).toBeLessThanOrEqual(MAX_PREAMBLE_CHARS + 200)
    expect(p).not.toContain(`F${MAX_FIELDS + 5}__c`)
    expect(p).not.toContain('x'.repeat(MAX_VALUE_CHARS + 50))
  })

  it('sanitizes control characters and backticks (no fence injection)', () => {
    expect(sanitize('a\u0000b```c\nd', 50)).not.toMatch(/[`\u0000\n]/)
    expect(sanitize('y'.repeat(500), 10).length).toBeLessThanOrEqual(11)
  })

  it('writeback hint lists only given kinds', () => {
    expect(writebackPreamble([])).toBeUndefined()
    const h = writebackPreamble(['updateField'])!
    expect(h).toContain('salesforce-action')
    expect(h).toContain('updateField')
    expect(h).not.toContain('createTask')
  })

  it('lists the updatable fields and says the app reports the outcome', () => {
    const h = writebackPreamble(['updateField'], ['Name', 'Industry', 'Bad`\nField'])!
    expect(h).toContain('Updatable fields: Name, Industry, Bad\' Field')
    expect(h).toContain('do not emit a block')
    expect(h).toContain('never say a change was made')
    expect(writebackPreamble(['updateField'])).toContain('Updatable fields: none')
    const other = writebackPreamble(['openUrl'], ['Name'])!
    expect(other).not.toContain('Updatable fields')
    expect(other).toContain('never say a change was made')
    const many = writebackPreamble(['updateField'], Array.from({ length: MAX_FIELDS + 5 }, (_, i) => `F${i}__c`))!
    expect(many).not.toContain(`F${MAX_FIELDS + 1}__c`)
  })

  it('exposes the author settings', () => {
    applyInit({ ...init({}), settings: { agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openUrl'] } })
    expect(getSettings()).toMatchObject({ agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openUrl'] })
  })
})
