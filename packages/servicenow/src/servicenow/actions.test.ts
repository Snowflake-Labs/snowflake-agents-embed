import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { AUTO_APPLY_KINDS, authorKinds, servicenowRegistration as reg } from './actions.js'
import { allowedWritebackKinds } from './effective.js'
import { applyInit, resetContext } from './context.js'
import * as bridgeMod from '../host/bridge.js'

const SYS = '0123456789abcdef0123456789abcdef'
const norm = (raw: Record<string, unknown>, kind: string) => reg.normalize!(raw, kind) as Record<string, unknown> | string

function ctx(allowWriteback = true, kinds = ['updateField', 'createRecord', 'addWorkNote']) {
  applyInit({
    context: { table: 'incident', sysId: SYS, number: 'INC1', fields: { priority: '3' } },
    user: {},
    settings: { allowWriteback, writebackKinds: kinds, updatableFields: ['priority', 'assignment_group'], createTables: ['incident_task'] },
  })
}

beforeEach(() => { resetContext(); resetCachedCeiling() })

describe('normalize: navigation', () => {
  it('openRecord validates table and sys_id', () => {
    expect(norm({ table: 'incident', sysId: SYS.toUpperCase() }, 'openRecord')).toEqual({ action: 'openRecord', table: 'incident', sysId: SYS })
    expect(typeof norm({ table: 'Incident; drop', sysId: SYS }, 'openRecord')).toBe('string')
    expect(typeof norm({ table: 'incident', sysId: 'abc' }, 'openRecord')).toBe('string')
  })
  it('openList takes an optional one-line query', () => {
    expect(norm({ table: 'incident', query: 'active=true^priority=1' }, 'openList')).toEqual({ action: 'openList', table: 'incident', query: 'active=true^priority=1' })
    expect(norm({ table: 'incident' }, 'openList')).toEqual({ action: 'openList', table: 'incident' })
    expect(typeof norm({ table: 'incident', query: 'a\nb' }, 'openList')).toBe('string')
    expect(typeof norm({ table: 'incident', query: 'x'.repeat(1001) }, 'openList')).toBe('string')
    expect(typeof norm({ table: '' }, 'openList')).toBe('string')
  })
  it('openUrl is https only', () => {
    expect(norm({ url: 'https://example.com/a' }, 'openUrl')).toMatchObject({ url: 'https://example.com/a' })
    for (const url of ['http://example.com', 'javascript:alert(1)', 'https://u:p@example.com', 'nope', '']) {
      expect(typeof norm({ url }, 'openUrl')).toBe('string')
    }
  })
})

describe('normalize: writes', () => {
  it('journal entries need the current record and text', () => {
    expect(norm({ text: 'hi' }, 'addWorkNote')).toBe('Not applied: there is no current record.')
    ctx()
    expect(norm({ text: ' Checked the mail relay ', table: 'other' }, 'addWorkNote')).toEqual({ action: 'addWorkNote', text: 'Checked the mail relay', table: 'incident', sysId: SYS })
    expect(norm({ text: 'Thanks' }, 'addComment')).toMatchObject({ action: 'addComment', sysId: SYS })
    expect(typeof norm({ text: '' }, 'addComment')).toBe('string')
    expect(typeof norm({ text: 'x'.repeat(4001) }, 'addWorkNote')).toBe('string')
  })
  it('updateField is limited to the current record and the updatable fields', () => {
    expect(norm({ field: 'priority', value: '1' }, 'updateField')).toBe('Not applied: there is no current record to update.')
    ctx()
    expect(norm({ field: 'priority', value: '1', sysId: 'OTHER' }, 'updateField')).toEqual({ action: 'updateField', field: 'priority', value: '1', table: 'incident', sysId: SYS })
    expect(norm({ field: 'state', value: '7' }, 'updateField'))
      .toBe(`Not applied: "state" can't be changed here. Updatable fields: priority, assignment_group.`)
    for (const value of [{ a: 1 }, 'x'.repeat(2001), Infinity]) expect(typeof norm({ field: 'priority', value }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'Bad-Name', value: 1 }, 'updateField')).toBe('string')
    expect(norm({ field: 'priority', value: null }, 'updateField')).toMatchObject({ value: null })
  })
  it('createRecord needs an allow-listed table and clean fields, and links the parent', () => {
    ctx()
    expect(norm({ table: 'incident_task', fields: { short_description: 'Restart relay', priority: 2 } }, 'createRecord')).toEqual({
      action: 'createRecord', table: 'incident_task', fields: { short_description: 'Restart relay', priority: 2 }, parentTable: 'incident', parentSysId: SYS,
    })
    expect(norm({ table: 'sys_user', fields: { name: 'x' } }, 'createRecord'))
      .toBe(`Not applied: records can't be created in "sys_user" here. Creatable tables: incident_task.`)
    for (const fields of [undefined, [], {}, { 'Bad Name': 1 }, { a: { b: 1 } }, Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, 1]))]) {
      expect(typeof norm({ table: 'incident_task', fields }, 'createRecord')).toBe('string')
    }
    expect(typeof norm({ table: 'Bad', fields: { a: 1 } }, 'createRecord')).toBe('string')
  })
  it('createRecord works without a current record (portal)', () => {
    applyInit({ context: null, user: {}, settings: { allowWriteback: true, writebackKinds: ['createRecord'], createTables: ['incident'] } })
    expect(norm({ table: 'incident', fields: { short_description: 'Laptop broken' } }, 'createRecord')).toEqual({
      action: 'createRecord', table: 'incident', fields: { short_description: 'Laptop broken' },
    })
  })
  it('rejects unknown kinds', () => expect(typeof norm({}, 'deleteRecord')).toBe('string'))
})

describe('apply policy', () => {
  it('auto-applies instance navigation only; writes and openUrl wait for a click', () => {
    expect(AUTO_APPLY_KINDS).toEqual(['openRecord', 'openList'])
    expect(AUTO_APPLY_KINDS).not.toContain('openUrl')
    expect(reg.autoApplyKinds).toBe(AUTO_APPLY_KINDS)
    expect(reg.fenceLanguage).toBe('servicenow-action')
  })
})

describe('effective kinds = ceiling ∩ author, default-deny', () => {
  it('denies by default', () => {
    ctx()
    expect(allowedWritebackKinds()).toEqual([])
  })
  it('denies when the author turned it off', () => {
    ctx(false)
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['updateField'] })
    expect(authorKinds()).toEqual([])
    expect(allowedWritebackKinds()).toEqual([])
  })
  it('intersects both sides', () => {
    ctx(true, ['updateField', 'createRecord', 'bogus'])
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['updateField', 'openUrl'] })
    expect(allowedWritebackKinds()).toEqual(['updateField'])
  })
})

describe('execute', () => {
  it('sends the action over the bridge and returns the summary', async () => {
    const request = vi.fn().mockResolvedValueOnce({ summary: 'Work note added to INC1' }).mockResolvedValueOnce(null)
    bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
    await expect(reg.execute({ action: 'addWorkNote', text: 'x' })).resolves.toBe('Work note added to INC1')
    await expect(reg.execute({ action: 'openUrl', url: 'https://x' })).resolves.toBe('Done.')
    expect(request).toHaveBeenCalledWith({ type: 'action', action: expect.objectContaining({ action: 'addWorkNote' }) })
    bridgeMod.setBridgeForTest(null)
  })
})

describe('describe: the Confirm prompt', () => {
  it('names the record and previews what the write changes', () => {
    ctx()
    expect(reg.describe!({ action: 'addWorkNote', text: 'Mail relay\n restarted' })).toBe('Add a work note to INC1:\n“Mail relay restarted”')
    expect(reg.describe!({ action: 'updateField', field: 'urgency', value: '1' })).toBe('Set urgency to “1” on INC1?')
    expect(reg.describe!({ action: 'createRecord', table: 'incident_task', parentSysId: SYS })).toBe('Create a record in incident_task under INC1?')
    expect(reg.describe!({ action: 'createRecord', table: 'incident', fields: { short_description: 'Laptop\n broken', caller_id: 'abc', urgency: 2 } }))
      .toBe('Create a record in incident?\n• short_description = “Laptop broken”\n• caller_id = “abc”\n• urgency = “2”')
    expect(reg.describe!({ action: 'openUrl', url: 'https://example.com/a?d=1' })).toBe('Open a link to example.com in a new tab?\nhttps://example.com/a?d=1')
    expect(reg.describe!({ action: 'addComment', text: 'x'.repeat(400) })).toMatch(/^Add a comment to INC1 \(visible to the caller\):\n“x{159}…”$/)
  })
  it('falls back to this record when there is no context', () => {
    expect(reg.describe!({ action: 'addWorkNote', text: 'hi' })).toBe('Add a work note to this record:\n“hi”')
  })
})
