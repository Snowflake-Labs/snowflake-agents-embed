import { beforeEach, describe, expect, it } from 'vitest'
import { applyInit, buildContextPreamble, getObject, getSettings, getTheme, MAX_PREAMBLE_CHARS, resetContext, sanitize, writebackPreamble } from './context.js'

beforeEach(() => resetContext())

describe('applyInit', () => {
  it('keeps a valid object, string lists and theme, and drops junk', () => {
    applyInit({
      context: { semanticObject: 'SalesOrder', key: '4500000123', fields: { SoldToParty: '1000' } },
      user: { name: 'Ada', locale: 'en' },
      settings: { agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openApp', 7 as never], updatableFields: ['PurchaseOrderByCustomer'], createObjects: ['PurchaseRequisition'] },
      theme: 'dark',
    })
    expect(getObject()?.key).toBe('4500000123')
    expect(getSettings()).toEqual({ agentFqn: 'DB.S.A', allowWriteback: true, writebackKinds: ['openApp'], updatableFields: ['PurchaseOrderByCustomer'], createObjects: ['PurchaseRequisition'] })
    expect(getTheme()).toBe('dark')
    applyInit({ context: { semanticObject: 1 } as never, user: undefined as never, settings: undefined as never })
    expect(getObject()).toBeNull()
    expect(getSettings().allowWriteback).toBe(false)
    expect(getTheme()).toBeUndefined()
  })
  it('replaces the previous object when the user moves to another app', () => {
    applyInit({ context: { semanticObject: 'SalesOrder', key: '1', fields: {} }, user: {}, settings: { allowWriteback: false, writebackKinds: [] } })
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] }, app: 'Customer-display' })
    expect(getObject()).toBeNull()
    expect(buildContextPreamble()).toContain('App: Customer-display')
  })
})

describe('buildContextPreamble', () => {
  it('is empty with no object and no surface', () => {
    expect(buildContextPreamble()).toBeUndefined()
  })
  it('lists the system, app, object, fields and user, sanitized', () => {
    applyInit({
      context: { semanticObject: 'SalesOrder', action: 'display', key: '4500000123', displayValue: 'Order for ACME', fields: { SoldToParty: '1000', Note: 'a`b\nc', Empty: null } },
      user: { name: 'Ada', locale: 'de' },
      settings: { allowWriteback: false, writebackKinds: [] },
      surface: 'flp',
      surfaceName: 'Fiori launchpad',
      system: 'S4H/100',
      app: 'SalesOrder-manage',
    })
    expect(buildContextPreamble()).toBe([
      '[SAP context]',
      'Surface: Fiori launchpad',
      'System: S4H/100',
      'App: SalesOrder-manage',
      'Object: SalesOrder 4500000123',
      'Record: Order for ACME',
      'SoldToParty: 1000',
      "Note: a'b c",
      'Empty: (empty)',
      'User: Ada',
      'Locale: de',
    ].join('\n'))
  })
  it('caps the preamble and the number of fields', () => {
    const fields = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`F${i}`, 'x'.repeat(200)]))
    applyInit({ context: { semanticObject: 'SalesOrder', key: '1', fields }, user: {}, settings: { allowWriteback: false, writebackKinds: [] } })
    const p = buildContextPreamble()!
    expect(p.length).toBeLessThanOrEqual(MAX_PREAMBLE_CHARS)
    expect(p.endsWith('…')).toBe(true)
    expect(sanitize('y'.repeat(300))).toHaveLength(200)
  })
  it('works for a launchpad home page with no object', () => {
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] }, surfaceName: 'SAP Build Work Zone' })
    expect(buildContextPreamble()).toBe('[SAP context]\nSurface: SAP Build Work Zone')
  })
})

describe('writebackPreamble', () => {
  it('describes the allowed kinds, fields and objects', () => {
    const p = writebackPreamble(['openApp', 'updateField', 'createDraft'], ['PurchaseOrderByCustomer'], ['PurchaseRequisition'])!
    expect(p).toContain('sap-action')
    expect(p).toContain('- openApp:')
    expect(p).toContain('Updatable fields: PurchaseOrderByCustomer')
    expect(p).toContain('Creatable objects: PurchaseRequisition')
    expect(p).toContain('own SAP authorizations')
    expect(p).toContain('click Confirm')
    expect(p).not.toContain('click Apply')
    expect(p).not.toContain('- addNote:')
  })
  it('says none when nothing is listed, and nothing for no kinds', () => {
    const p = writebackPreamble(['updateField', 'createDraft'])!
    expect(p).toContain('Updatable fields: none')
    expect(p).toContain('Creatable objects: none')
    expect(writebackPreamble([])).toBeUndefined()
    expect(writebackPreamble(['bogus'])).toBeUndefined()
  })
})
