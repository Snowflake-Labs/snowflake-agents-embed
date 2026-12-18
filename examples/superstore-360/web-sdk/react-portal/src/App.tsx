// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// A portal page: an orders table with Region and Segment pickers, and the Superstore agent beside it.
// The page state goes to the agent as context; the agent may ask the page to filter (setFilter) or to
// open an order (custom:open-order). The page applies what it understands and refuses the rest.
import { useMemo, useState } from 'react'
import { SnowflakeAgentChat, type ActionResult, type WebAction } from '@snowflake-agents/web-sdk/react'
import { HelpTip } from './HelpTip.js'
import { applyFilters, describe, distinct, ORDERS, reduceSetFilter, type Filters, type Order } from './orders.js'

const EDGE_URL = import.meta.env.VITE_EDGE_URL ?? 'http://localhost:8080'
const AGENT = 'SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT'
const ALLOWED_ACTIONS = ['setFilter', 'custom:open-order']
const PAGE_SIZE = 50

/** Dev-JWT mode: the dev minter in vite.config.mjs stands in for your backend. A real portal calls its own. */
async function getToken() {
  const res = await fetch('/dev/token', { cache: 'no-store' })
  if (!res.ok) throw new Error(`/dev/token ${res.status}`)
  return (await res.json()) as { token: string; expiresIn: number }
}
const tokenProvider = import.meta.env.VITE_DEV_JWT === '1' ? getToken : undefined

const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

export function App() {
  const [filters, setFilters] = useState<Filters>({})
  const [openOrder, setOpenOrder] = useState<string | null>(null)
  const rows = useMemo(() => applyFilters(filters), [filters])
  const totals = useMemo(() => rows.reduce((t, o) => ({ sales: t.sales + o.SALES, profit: t.profit + o.PROFIT }), { sales: 0, profit: 0 }), [rows])

  // Untrusted page context: the agent sees what the user sees, nothing more.
  const context = useMemo(() => ({
    page: 'Superstore orders',
    filters: describe(filters),
    visibleOrderLines: rows.length,
    visibleSales: Math.round(totals.sales),
    ...(openOrder ? { openOrder } : {}),
  }), [filters, rows.length, totals.sales, openOrder])

  const pick = (column: 'REGION' | 'SEGMENT', value: string) => {
    setFilters((f) => {
      const next = { ...f }
      if (value) next[column] = { op: 'eq', value }
      else delete next[column]
      return next
    })
  }

  // Runs once per action per message. Return a result; the chat shows its message on the action chip.
  function onAction(action: WebAction): ActionResult {
    if (action.kind === 'setFilter') {
      const r = reduceSetFilter(filters, action)
      if ('error' in r) return { ok: false, message: r.error }
      setFilters(r.filters)
      return { ok: true, message: r.message }
    }
    if (action.kind === 'custom:open-order') {
      const id = (action.payload as { orderId?: unknown } | undefined)?.orderId
      if (typeof id !== 'string' || !ORDERS.some((o) => o.ORDER_ID === id)) return { ok: false, message: `No order ${JSON.stringify(id)}.` }
      setOpenOrder(id)
      return { ok: true, message: `Opened ${id}` }
    }
    return { ok: false, message: `This page does not handle ${action.kind}.` }
  }

  const eqValue = (c: 'REGION' | 'SEGMENT') => (filters[c]?.op === 'eq' ? filters[c].value : '')

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 660px', height: '100vh', font: '14px/1.4 system-ui, sans-serif' }}>
      <main style={{ padding: 24, overflow: 'auto' }}>
        <h1 style={{ marginTop: 0 }}>Superstore orders<HelpTip /></h1>
        <div style={{ display: 'flex', gap: 16, alignItems: 'end', flexWrap: 'wrap' }}>
          <Picker label="Region" value={eqValue('REGION')} options={distinct('REGION')} onChange={(v) => pick('REGION', v)} />
          <Picker label="Segment" value={eqValue('SEGMENT')} options={distinct('SEGMENT')} onChange={(v) => pick('SEGMENT', v)} />
          <button type="button" onClick={() => setFilters({})} disabled={!Object.keys(filters).length}>Clear filters</button>
        </div>
        <p>
          {Object.entries(describe(filters)).map(([c, v]) => <code key={c} style={{ marginRight: 8 }}>{c}: {v}</code>)}
          {rows.length.toLocaleString()} order lines · {money(totals.sales)} sales · {money(totals.profit)} profit
        </p>
        {openOrder && <OrderPanel id={openOrder} onClose={() => setOpenOrder(null)} />}
        <OrdersTable rows={rows.slice(0, PAGE_SIZE)} onOpen={setOpenOrder} />
        {rows.length > PAGE_SIZE && <p>Showing the first {PAGE_SIZE}.</p>}
      </main>
      <aside style={{ borderLeft: '1px solid #ddd' }}>
        <SnowflakeAgentChat
          edgeUrl={EDGE_URL}
          agent={AGENT}
          getToken={tokenProvider}
          context={context}
          allowedActions={ALLOWED_ACTIONS}
          onAction={onAction}
          onError={(e) => console.warn('agent embed error', e.message)}
          onAuthError={(e) => console.warn('agent embed auth error', e.status, e.message)}
        />
      </aside>
    </div>
  )
}

function Picker(p: { label: string; value: string; options: string[]; onChange(v: string): void }) {
  return (
    <label>
      {p.label}<br />
      <select value={p.value} onChange={(e) => p.onChange(e.target.value)}>
        <option value="">All</option>
        {p.options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  )
}

function OrdersTable({ rows, onOpen }: { rows: Order[]; onOpen(id: string): void }) {
  return (
    <table style={{ borderCollapse: 'collapse', width: '100%' }}>
      <thead>
        <tr>{['Order', 'Date', 'Customer', 'Segment', 'Region', 'Category', 'Sales', 'Profit'].map((h) => <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((o, i) => (
          <tr key={`${o.ORDER_ID}-${i}`}>
            <td><button type="button" onClick={() => onOpen(o.ORDER_ID)} style={{ all: 'unset', cursor: 'pointer', color: '#1a5fb4' }}>{o.ORDER_ID}</button></td>
            <td>{o.ORDER_DATE}</td><td>{o.CUSTOMER_NAME}</td><td>{o.SEGMENT}</td><td>{o.REGION}</td><td>{o.CATEGORY}</td>
            <td>{money(o.SALES)}</td><td>{money(o.PROFIT)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function OrderPanel({ id, onClose }: { id: string; onClose(): void }) {
  const lines = ORDERS.filter((o) => o.ORDER_ID === id)
  const first = lines[0]
  return (
    <section style={{ border: '1px solid #ccc', borderRadius: 6, padding: 12, margin: '12px 0' }}>
      <button type="button" onClick={onClose} style={{ float: 'right' }}>Close</button>
      <h2 style={{ marginTop: 0 }}>Order {id}</h2>
      <p>{first.CUSTOMER_NAME} ({first.SEGMENT}) · {first.STATE_PROVINCE}, {first.REGION} · ordered {first.ORDER_DATE}</p>
      <ul>{lines.map((o, i) => <li key={i}>{o.QUANTITY} × {o.PRODUCT_NAME} ({o.SUB_CATEGORY}): {money(o.SALES)}</li>)}</ul>
    </section>
  )
}
