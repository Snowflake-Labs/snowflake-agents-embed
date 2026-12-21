/**
 * Live write-back on the CAL system, straight at the ICF service as SFA_E2E_AGT (the SPA's bridge makes these same calls):
 * addNote, updateField (set, read back, restore) and createDraft, the replay guard, and the layer-2 refusals.
 * Needs ZSFAGENTS_CFG to enable the kinds (WRITEBACK_KINDS, UPDATABLE_FIELDS, CREATE_OBJECTS). Creates one note and one
 * purchase requisition on the sandbox system per run.
 */
import { expect, test, type APIRequestContext } from '@playwright/test'
import { base, client, creds, live } from './helpers.js'

test.skip(!live, 'SAP_BASE_URL and the SFA_E2E_* users are not set')

const ORDER = process.env.SAP_SALES_ORDER?.replace(/^0+/, '') || '3974'
const H = { 'X-SfAgents': '1', 'Sec-Fetch-Site': 'same-origin' }
const url = (route: string) => `/sap/bc/zsfagents/${route}?sap-client=${client}`

async function as(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, who: 'AGT' | 'NOR' | 'UNM') {
  const ctx = await playwright.request.newContext({ baseURL: base, ignoreHTTPSErrors: true, httpCredentials: { username: creds(who).user ?? '', password: creds(who).password ?? '' } })
  const cfg = (await (await ctx.get(url('config'), { headers: H })).json().catch(() => ({}))) as { csrf?: string }
  return { ctx, csrf: cfg.csrf ?? '' }
}
const act = (s: { ctx: APIRequestContext; csrf: string }, body: object, id = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`) =>
  s.ctx.post(url('action'), { headers: { ...H, 'X-CSRF-Token': s.csrf, 'X-SfAgents-Request': id, 'Content-Type': 'application/json' }, data: body })
const poOf = async (s: { ctx: APIRequestContext; csrf: string }) => {
  const res = await s.ctx.post(url('context'), { headers: { ...H, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json' }, data: { semanticObject: 'SalesOrder', key: ORDER } })
  expect(res.status()).toBe(200)
  return ((await res.json()) as { fields?: Record<string, string> }).fields?.PurchaseOrderByCustomer
}

test.describe.configure({ mode: 'serial' })

test('addNote writes a text under the user, and a repeated request id is refused', async ({ playwright }) => {
  const s = await as(playwright, 'AGT')
  const id = `e2e-note-${Date.now()}`
  const res = await act(s, { action: 'addNote', semanticObject: 'SalesOrder', key: ORDER, text: 'Snowflake Agents e2e note' }, id)
  expect(res.status(), await res.text()).toBe(200)
  expect(((await res.json()) as { summary: string }).summary).toMatch(/Note added to SalesOrder/)
  expect((await act(s, { action: 'addNote', semanticObject: 'SalesOrder', key: ORDER, text: 'again' }, id)).status()).toBe(409)
})

test('updateField sets PurchaseOrderByCustomer, reads back, and restores it', async ({ playwright }) => {
  // On a system with approval rules a changed order can go into approval, after which SAP refuses even the restore. Opt in per order.
  test.skip(process.env.SAP_E2E_CHANGE_ORDER !== '1', 'set SAP_E2E_CHANGE_ORDER=1 to change (and restore) the order in SAP_SALES_ORDER')
  const s = await as(playwright, 'AGT')
  const before = (await poOf(s)) ?? ''
  const mark = `SFA-E2E-${Date.now() % 100000}`
  const set = await act(s, { action: 'updateField', semanticObject: 'SalesOrder', key: ORDER, field: 'PurchaseOrderByCustomer', value: mark })
  expect(set.status(), await set.text()).toBe(200)
  try {
    expect(await poOf(s)).toBe(mark)
  } finally {
    // The first change's enqueue lock can outlive its request for a few seconds, so SAP refuses an immediate second change.
    let status = 0
    for (let i = 0; i < 10 && status !== 200; i++) {
      if (i) await new Promise((r) => setTimeout(r, 3_000))
      status = (await act(s, { action: 'updateField', semanticObject: 'SalesOrder', key: ORDER, field: 'PurchaseOrderByCustomer', value: before })).status()
    }
    expect(status).toBe(200)
  }
  expect(await poOf(s)).toBe(before)
})

test('a field outside UPDATABLE_FIELDS and an unlisted object are refused in ABAP', async ({ playwright }) => {
  const s = await as(playwright, 'AGT')
  expect((await act(s, { action: 'updateField', semanticObject: 'SalesOrder', key: ORDER, field: 'SoldToParty', value: '1' })).status()).toBe(403)
  expect((await act(s, { action: 'createDraft', object: 'PurchaseOrder', fields: { material: 'X', plant: process.env.SAP_E2E_PLANT || '1710', quantity: '1' } })).status()).toBe(403)
  expect((await act(s, { action: 'deleteObject' })).status()).toBe(400)
})

test('createDraft creates a purchase requisition for review', async ({ playwright }) => {
  const s = await as(playwright, 'AGT')
  const res = await act(s, {
    action: 'createDraft', object: 'PurchaseRequisition', parentObject: 'SalesOrder', parentKey: ORDER,
    fields: { material: process.env.SAP_E2E_MATERIAL || 'TG14', plant: process.env.SAP_E2E_PLANT || '1710', quantity: '1', short_text: 'Snowflake Agents e2e' },
  })
  expect(res.status(), await res.text()).toBe(200)
  expect(((await res.json()) as { summary: string }).summary).toMatch(/Created PurchaseRequisition \d+/)
})

test('a user with the role but no SAP authorization for the order is refused by SAP', async ({ playwright }) => {
  // SFA_E2E_UNM has ZSFAGENTS_USER but, unlike SFA_E2E_AGT (SAP_ALL), no V_VBAK_VKO: the AUTHORITY-CHECK in ABAP says no.
  const s = await as(playwright, 'UNM')
  const res = await act(s, { action: 'addNote', semanticObject: 'SalesOrder', key: ORDER, text: 'must not be written' })
  expect(res.status()).toBe(403)
  expect(await res.text()).toMatch(/not authorized/)
})

test('a user without the role cannot write', async ({ playwright }) => {
  const s = await as(playwright, 'NOR')
  expect(s.csrf).toBe('')
  expect((await act(s, { action: 'addNote', semanticObject: 'SalesOrder', key: ORDER, text: 'x' })).status()).toBe(403)
})

test('context reads honour DCL: the user with no sales authorization gets no field values, the one with it does', async ({ playwright }) => {
  const read = async (who: 'AGT' | 'UNM') => {
    const s = await as(playwright, who)
    const res = await s.ctx.post(url('context'), { headers: { ...H, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json' }, data: { semanticObject: 'SalesOrder', key: ORDER } })
    return { status: res.status(), fields: ((await res.json().catch(() => ({}))) as { fields?: Record<string, string> }).fields ?? {} }
  }
  const full = await read('AGT')
  expect(full.status).toBe(200)
  expect(Object.keys(full.fields).length).toBeGreaterThan(0)
  const restricted = await read('UNM')
  expect(Object.keys(restricted.fields)).toHaveLength(0)
})
