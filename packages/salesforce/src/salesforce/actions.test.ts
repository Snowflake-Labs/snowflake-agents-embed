import { describe, it, expect, beforeEach, vi } from 'vitest'
import { salesforceRegistration as reg, authorKinds, describe as describeAction, AUTO_APPLY_KINDS } from './actions.js'
import { allowedWritebackKinds } from './effective.js'
import { applyInit, resetContext } from './context.js'
import { setCachedCeiling, resetCachedCeiling, DEFAULT_CEILING } from '@snowflake-agents-embed/chat-core/writeback'
import * as bridgeMod from '../host/bridge.js'

const norm = (raw: Record<string, unknown>, kind: string) => reg.normalize!(raw, kind) as Record<string, unknown> | string

function ctx(allowWriteback = true, kinds = ['updateField', 'createTask']) {
  applyInit({
    context: { objectApiName: 'Account', recordId: '001000000000001AAA', fields: { Industry: 'Retail' } },
    user: {},
    settings: { allowWriteback, writebackKinds: kinds },
  })
}

beforeEach(() => { resetContext(); resetCachedCeiling() })

describe('normalize', () => {
  it('validates record ids and api names', () => {
    expect(norm({ recordId: '001000000000001AAA' }, 'navigateToRecord')).toMatchObject({ recordId: '001000000000001AAA' })
    expect(typeof norm({ recordId: "x'; DROP" }, 'navigateToRecord')).toBe('string')
    expect(norm({ objectApiName: 'My_Obj__c' }, 'navigateToList')).toMatchObject({ objectApiName: 'My_Obj__c' })
    expect(typeof norm({ objectApiName: '1bad' }, 'navigateToList')).toBe('string')
  })

  it('openUrl is https only', () => {
    expect(norm({ url: 'https://example.com/a' }, 'openUrl')).toMatchObject({ url: 'https://example.com/a' })
    for (const url of ['http://example.com', 'javascript:alert(1)', 'https://u:p@example.com', 'nope', '']) {
      expect(typeof norm({ url }, 'openUrl')).toBe('string')
    }
  })

  it('updateField is limited to the current record and its allow-listed fields', () => {
    expect(norm({ field: 'Industry', value: 'x' }, 'updateField')).toBe('Not applied: there is no current record to update.')
    ctx()
    expect(norm({ field: 'Industry', value: 'Tech', recordId: 'OTHER' }, 'updateField')).toMatchObject({
      field: 'Industry', value: 'Tech', recordId: '001000000000001AAA', objectApiName: 'Account',
    })
    expect(norm({ field: 'BillingStreet', value: '15 Coulsdon Road' }, 'updateField'))
      .toBe(`Not applied: "BillingStreet" can't be changed here. Editable fields: Industry.`)
    expect(typeof norm({ field: 'Industry', value: { a: 1 } }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'Industry', value: 'x'.repeat(3000) }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'Industry', value: Infinity }, 'updateField')).toBe('string')
  })

  it('createTask validates subject, date and description', () => {
    ctx()
    expect(norm({ subject: 'Call', dueDate: '2026-12-01', description: 'd' }, 'createTask')).toMatchObject({ subject: 'Call', dueDate: '2026-12-01', whatId: '001000000000001AAA' })
    expect(typeof norm({ subject: '' }, 'createTask')).toBe('string')
    expect(typeof norm({ subject: 'x'.repeat(256) }, 'createTask')).toBe('string')
    expect(typeof norm({ subject: 'a', dueDate: '12/01/2026' }, 'createTask')).toBe('string')
    expect(typeof norm({ subject: 'a', dueDate: '2026-13-45' }, 'createTask')).toBe('string')
  })

  it('rejects unknown kinds', () => expect(typeof norm({}, 'deleteRecord')).toBe('string'))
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
    ctx(true, ['updateField', 'createTask', 'bogus'])
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['updateField', 'openUrl'] })
    expect(allowedWritebackKinds()).toEqual(['updateField'])
  })
})

describe('execute', () => {
  it('sends the action over the bridge and returns the summary', async () => {
    const request = vi.fn().mockResolvedValue({ summary: 'Updated Industry' })
    bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
    await expect(reg.execute({ action: 'updateField', field: 'Industry', value: 'x' })).resolves.toBe('Updated Industry')
    expect(request).toHaveBeenCalledWith({ type: 'action', action: expect.objectContaining({ action: 'updateField' }) })
    bridgeMod.setBridgeForTest(null)
  })
})

const shouldAutoApply = (k: string, r: typeof reg) => (r.autoApplyKinds ?? []).includes(k) && !r.promptBeforeAuto?.()

describe('auto-apply (WB-1)', () => {
  it('auto-applies only in-app navigation', () => {
    expect(reg.autoApplyKinds).toBe(AUTO_APPLY_KINDS)
    expect([...AUTO_APPLY_KINDS].sort()).toEqual(['navigateToList', 'navigateToRecord'])
    expect(shouldAutoApply('navigateToRecord', reg)).toBe(true)
    expect(shouldAutoApply('navigateToList', reg)).toBe(true)
  })
  it('record writes and openUrl wait for a Confirm click', () => {
    for (const k of ['updateField', 'createTask', 'openUrl']) expect(shouldAutoApply(k, reg)).toBe(false)
  })
  it('describes what Confirm will do', () => {
    expect(describeAction({ action: 'updateField', field: 'Status', value: 'Closed', objectApiName: 'Case' }))
      .toBe('Set Status to “Closed” on this Case record?')
    expect(describeAction({ action: 'createTask', subject: 'Call back', dueDate: '2026-12-01' })).toBe('Create a task “Call back” due 2026-12-01?')
    expect(describeAction({ action: 'openUrl', url: 'https://example.com/' })).toBe('Open this link?\nhttps://example.com/')
    expect(reg.describe).toBe(describeAction)
  })
})
