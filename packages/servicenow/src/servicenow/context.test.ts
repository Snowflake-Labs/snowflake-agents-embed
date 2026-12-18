import { beforeEach, describe, expect, it } from 'vitest'
import { applyInit, buildContextPreamble, getRecord, getSettings, getTheme, MAX_PREAMBLE_CHARS, resetContext, sanitize, writebackPreamble } from './context.js'

const SYS = '0123456789abcdef0123456789abcdef'

beforeEach(() => resetContext())

describe('applyInit', () => {
  it('keeps a valid record, string lists and theme, and drops junk', () => {
    applyInit({
      context: { table: 'incident', sysId: SYS, number: 'INC0010001', fields: { priority: '1 - Critical' } },
      user: { name: 'Ada', locale: 'en' },
      settings: { agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openRecord', 7 as never], updatableFields: ['priority'], createTables: ['incident_task'] },
      theme: 'dark',
    })
    expect(getRecord()?.number).toBe('INC0010001')
    expect(getSettings()).toEqual({ agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openRecord'], updatableFields: ['priority'], createTables: ['incident_task'] })
    expect(getTheme()).toBe('dark')
    applyInit({ context: { table: 1 } as never, user: undefined as never, settings: undefined as never })
    expect(getRecord()).toBeNull()
    expect(getSettings().allowWriteback).toBe(false)
    expect(getTheme()).toBeUndefined()
  })
})

describe('buildContextPreamble', () => {
  it('is empty with no record and no surface', () => {
    expect(buildContextPreamble()).toBeUndefined()
  })
  it('lists the record, fields, surface and user, sanitized', () => {
    applyInit({
      context: { table: 'incident', sysId: SYS, number: 'INC1', displayValue: 'Email down', fields: { short_description: 'Mail `rm -rf`\nnow', caller_id: null } },
      user: { name: 'Ada', locale: 'en_US' },
      settings: { allowWriteback: false, writebackKinds: [] },
      surface: 'workspace',
      surfaceName: 'Service Operations Workspace',
    })
    const p = buildContextPreamble()!
    expect(p).toContain('[ServiceNow context]')
    expect(p).toContain('Surface: Service Operations Workspace')
    expect(p).toContain(`Sys ID: ${SYS}`)
    expect(p).toContain('Number: INC1')
    expect(p).toContain('Record: Email down')
    expect(p).toContain("short_description: Mail 'rm -rf' now")
    expect(p).toContain('caller_id: (empty)')
    expect(p).toContain('User: Ada')
    expect(p).not.toContain('`')
  })
  it('caps the preamble', () => {
    const fields = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 'x'.repeat(300)]))
    applyInit({ context: { table: 'incident', sysId: SYS, fields }, user: {}, settings: { allowWriteback: false, writebackKinds: [] } })
    expect(buildContextPreamble()!.length).toBeLessThanOrEqual(MAX_PREAMBLE_CHARS)
  })
  it('works for a portal with no record', () => {
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] }, surface: 'portal', surfaceName: 'Employee Center' })
    expect(buildContextPreamble()).toBe('[ServiceNow context]\nSurface: Employee Center')
  })
})

describe('sanitize', () => {
  it('strips control characters and caps', () => {
    expect(sanitize('a\u0000b')).toBe('a b')
    expect(sanitize('x'.repeat(10), 5)).toBe('xxxx…')
  })
})

describe('writebackPreamble', () => {
  it('is empty with no kinds', () => expect(writebackPreamble([])).toBeUndefined())
  it('describes the allowed kinds, fields and tables', () => {
    const p = writebackPreamble(['openRecord', 'updateField', 'createRecord', 'bogus'], ['priority'], ['incident_task'])!
    expect(p).toContain('servicenow-action')
    expect(p).toContain('- openRecord:')
    expect(p).not.toContain('bogus')
    expect(p).toContain('Updatable fields: priority')
    expect(p).toContain('Creatable tables: incident_task')
  })
  it('says none when nothing is listed', () => {
    const p = writebackPreamble(['updateField', 'createRecord'])!
    expect(p).toContain('Updatable fields: none')
    expect(p).toContain('Creatable tables: none')
  })
  it('is empty when no kind is known', () => expect(writebackPreamble(['bogus'])).toBeUndefined())
})
