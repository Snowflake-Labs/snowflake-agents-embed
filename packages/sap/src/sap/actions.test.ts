import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { AUTO_APPLY_KINDS, authorKinds, sapRegistration as reg } from './actions.js'
import { allowedWritebackKinds } from './effective.js'
import { applyInit, resetContext } from './context.js'
import * as bridgeMod from '../host/bridge.js'

const norm = (raw: Record<string, unknown>, kind: string) => reg.normalize!(raw, kind) as Record<string, unknown> | string

function ctx(allowWriteback = true, kinds = ['updateField', 'createDraft', 'addNote']) {
  applyInit({
    context: { semanticObject: 'SalesOrder', key: '4500000123', fields: { SoldToParty: '1000' } },
    user: {},
    settings: { allowWriteback, writebackKinds: kinds, updatableFields: ['PurchaseOrderByCustomer', 'Note'], createObjects: ['PurchaseRequisition'] },
  })
}

beforeEach(() => { resetContext(); resetCachedCeiling() })

describe('normalize: navigation', () => {
  it('openApp validates the intent and keeps short string params', () => {
    expect(norm({ semanticObject: 'SalesOrder', launchAction: 'display', params: { SalesOrder: '4500000123', n: 5 } }, 'openApp')).toEqual({
      action: 'openApp', semanticObject: 'SalesOrder', launchAction: 'display', params: { SalesOrder: '4500000123', n: '5' },
    })
    expect(norm({ semanticObject: 'Customer' }, 'openApp')).toMatchObject({ launchAction: 'display', params: {} })
    for (const bad of [
      { semanticObject: 'Sales Order' },
      { semanticObject: 'SalesOrder#Shell-home' },
      { semanticObject: 'SalesOrder', launchAction: 'a-b' },
      { semanticObject: 'SalesOrder', params: [] },
      { semanticObject: 'SalesOrder', params: { 'a b': '1' } },
      { semanticObject: 'SalesOrder', params: { a: 'x'.repeat(101) } },
      { semanticObject: 'SalesOrder', params: { a: 'line\nbreak' } },
      { semanticObject: 'SalesOrder', params: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`p${i}`, '1'])) },
    ]) {
      expect(typeof norm(bad, 'openApp')).toBe('string')
    }
  })
  it('setFilter needs at least one filter', () => {
    expect(norm({ semanticObject: 'SalesOrder', launchAction: 'manage', filters: { SoldToParty: '1000' } }, 'setFilter')).toEqual({
      action: 'setFilter', semanticObject: 'SalesOrder', launchAction: 'manage', filters: { SoldToParty: '1000' },
    })
    expect(typeof norm({ semanticObject: 'SalesOrder', filters: {} }, 'setFilter')).toBe('string')
    expect(typeof norm({ semanticObject: 'SalesOrder' }, 'setFilter')).toBe('string')
  })
  it('openUrl takes https links only', () => {
    expect(norm({ url: 'https://help.sap.com/x' }, 'openUrl')).toEqual({ action: 'openUrl', url: 'https://help.sap.com/x' })
    for (const url of ['http://x.example', 'javascript:alert(1)', 'https://u:p@x.example', '', 'nope']) {
      expect(typeof norm({ url }, 'openUrl')).toBe('string')
    }
  })
})

describe('normalize: writes', () => {
  it('addNote needs the current object and text', () => {
    expect(typeof norm({ text: 'hi' }, 'addNote')).toBe('string')
    ctx()
    expect(norm({ text: ' call back ' }, 'addNote')).toEqual({ action: 'addNote', text: 'call back', semanticObject: 'SalesOrder', key: '4500000123' })
    expect(typeof norm({}, 'addNote')).toBe('string')
    expect(typeof norm({ text: 'x'.repeat(4001) }, 'addNote')).toBe('string')
  })
  it('updateField is limited to the current object and the updatable fields', () => {
    expect(typeof norm({ field: 'Note', value: 'x' }, 'updateField')).toBe('string')
    ctx()
    expect(norm({ field: 'Note', value: 'x' }, 'updateField')).toEqual({
      action: 'updateField', field: 'Note', value: 'x', semanticObject: 'SalesOrder', key: '4500000123',
    })
    expect(norm({ field: 'SoldToParty', value: '2' }, 'updateField')).toMatch(/can't be changed here.*PurchaseOrderByCustomer, Note/)
    expect(typeof norm({ field: 'Note', value: { a: 1 } }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'Note', value: Infinity }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'Note', value: 'x'.repeat(2001) }, 'updateField')).toBe('string')
    expect(typeof norm({ field: 'bad field', value: 'x' }, 'updateField')).toBe('string')
  })
  it('updateField accepts a qualified CFG token as the CDS field', () => {
    applyInit({
      context: { semanticObject: 'SalesOrder', key: '4500000123', fields: { SoldToParty: '1000' } },
      user: {},
      settings: {
        allowWriteback: true,
        writebackKinds: ['updateField'],
        updatableFields: ['SalesOrder.PurchaseOrderByCustomer'],
        createObjects: [],
      },
    })
    expect(norm({ field: 'PurchaseOrderByCustomer', value: 'DEMO-3974' }, 'updateField')).toEqual({
      action: 'updateField', field: 'PurchaseOrderByCustomer', value: 'DEMO-3974', semanticObject: 'SalesOrder', key: '4500000123',
    })
    expect(norm({ field: 'SoldToParty', value: '2' }, 'updateField')).toMatch(/can't be changed here/)
  })
  it('createDraft needs an allow-listed object and clean fields, and links the current object', () => {
    ctx()
    expect(norm({ object: 'PurchaseRequisition', fields: { Material: 'M-01', Quantity: 5 } }, 'createDraft')).toEqual({
      action: 'createDraft', object: 'PurchaseRequisition', fields: { Material: 'M-01', Quantity: 5 },
      parentObject: 'SalesOrder', parentKey: '4500000123',
    })
    expect(norm({ object: 'SalesOrder', fields: { a: 1 } }, 'createDraft')).toMatch(/Creatable objects: PurchaseRequisition/)
    for (const bad of [
      { object: 'PurchaseRequisition' },
      { object: 'PurchaseRequisition', fields: [] },
      { object: 'PurchaseRequisition', fields: {} },
      { object: 'PurchaseRequisition', fields: { 'bad name': 1 } },
      { object: 'PurchaseRequisition', fields: { a: { x: 1 } } },
      { object: 'PurchaseRequisition', fields: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`F${i}`, 1])) },
    ]) {
      expect(typeof norm(bad, 'createDraft')).toBe('string')
    }
  })
  it('createDraft works with no current object (launchpad home)', () => {
    applyInit({ context: null, user: {}, settings: { allowWriteback: true, writebackKinds: ['createDraft'], createObjects: ['PurchaseRequisition'] } })
    expect(norm({ object: 'PurchaseRequisition', fields: { Material: 'M-01' } }, 'createDraft')).toEqual({
      action: 'createDraft', object: 'PurchaseRequisition', fields: { Material: 'M-01' },
    })
  })
  it('rejects unknown kinds, including the ServiceNow ones', () => {
    for (const kind of ['deleteObject', 'openRecord', 'addWorkNote']) expect(typeof norm({}, kind)).toBe('string')
  })
})

describe('apply policy', () => {
  it('auto-applies navigation only; writes wait for a click', () => {
    expect(AUTO_APPLY_KINDS).toEqual(['openApp', 'setFilter'])
    expect(AUTO_APPLY_KINDS).not.toContain('openUrl')
    expect(reg.autoApplyKinds).toBe(AUTO_APPLY_KINDS)
    expect(reg.fenceLanguage).toBe('sap-action')
    expect(reg.promptBeforeAuto!({ action: 'openApp' })).toBe(false)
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
    ctx(true, ['updateField', 'createDraft', 'bogus'])
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['updateField', 'openUrl'] })
    expect(allowedWritebackKinds()).toEqual(['updateField'])
  })
})

describe('execute', () => {
  it('sends the action over the bridge and returns the summary', async () => {
    const request = vi.fn().mockResolvedValueOnce({ summary: 'Note added to SalesOrder 4500000123' }).mockResolvedValueOnce(null)
    bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
    await expect(reg.execute({ action: 'addNote', text: 'x' })).resolves.toBe('Note added to SalesOrder 4500000123')
    await expect(reg.execute({ action: 'openUrl', url: 'https://x' })).resolves.toBe('Done.')
    expect(request).toHaveBeenCalledWith({ type: 'action', action: expect.objectContaining({ action: 'addNote' }) })
    bridgeMod.setBridgeForTest(null)
  })
})

describe('describe: the Confirm prompt', () => {
  it('names the object and previews what the write changes', () => {
    ctx()
    expect(reg.describe!({ action: 'addNote', text: 'Call\n back' })).toBe('Add a note to SalesOrder 4500000123:\n“Call back”')
    expect(reg.describe!({ action: 'updateField', field: 'Note', value: 'x' })).toBe('Set Note to “x” on SalesOrder 4500000123?')
    expect(reg.describe!({ action: 'createDraft', object: 'PurchaseRequisition', parentKey: '4500000123' })).toBe(
      'Create a draft PurchaseRequisition from SalesOrder 4500000123?',
    )
    expect(reg.describe!({ action: 'addNote', text: 'x'.repeat(400) })).toMatch(/^Add a note to SalesOrder 4500000123:\n“x{159}…”$/)
    expect(reg.describe!({ action: 'openApp' })).toBe('Apply openApp?')
    expect(reg.describe!({ action: 'createDraft', object: 'PurchaseRequisition', fields: { Material: 'TG11', Quantity: 5 } })).toBe(
      'Create a draft PurchaseRequisition?\n• Material = “TG11”\n• Quantity = “5”',
    )
    expect(reg.describe!({ action: 'openUrl', url: 'https://help.sap.com/x' })).toBe('Open a link to help.sap.com in a new tab?\nhttps://help.sap.com/x')
  })
  it('falls back to this object when there is no context', () => {
    expect(reg.describe!({ action: 'addNote', text: 'hi' })).toBe('Add a note to this object:\n“hi”')
  })
})
