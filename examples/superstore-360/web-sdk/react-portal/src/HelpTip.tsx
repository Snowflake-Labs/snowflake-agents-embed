// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// A "?" next to the page title. Click opens a popover that says how the agent is embedded and shows the code to copy.
import { useEffect, useId, useRef, useState } from 'react'
import { EMBED_SNIPPET } from './snippet.js'

const STEPS = [
  'The chat is framed from your edge (edgeUrl), so no Snowflake credential reaches the browser.',
  'getToken returns a short-lived JWT that your own backend signs for the signed-in user.',
  'context tells the agent what this page shows (filters, totals, the open order). Keep it small and non-sensitive.',
  'allowedActions plus onAction let the agent change the page. Nothing runs unless you list it.',
]

export function HelpTip() {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [open])

  async function copy() {
    try {
      await navigator.clipboard.writeText(EMBED_SNIPPET)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard blocked: the text stays selectable */ }
  }

  return (
    <span ref={root} style={{ position: 'relative', marginLeft: 10, fontSize: 14, fontWeight: 400, verticalAlign: 'middle' }}>
      <button
        type="button"
        aria-label="How is the agent embedded?"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        style={{ width: 24, height: 24, borderRadius: '50%', border: '1px solid #888', background: open ? '#eef' : '#fff', cursor: 'pointer', font: 'inherit', fontWeight: 600 }}
      >?</button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Embed this agent in your React app"
          style={{ position: 'absolute', top: 32, left: 0, zIndex: 10, width: 540, maxWidth: '80vw', padding: 16, background: '#fff', border: '1px solid #ccc', borderRadius: 8, boxShadow: '0 6px 24px rgba(0,0,0,.18)' }}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>Embed this agent in your React app</strong>
          <ol style={{ margin: '0 0 12px', paddingLeft: 20 }}>
            {STEPS.map((s) => <li key={s} style={{ marginBottom: 4 }}>{s}</li>)}
          </ol>
          <div style={{ position: 'relative' }}>
            <pre style={{ margin: 0, padding: 12, background: '#f6f6f6', borderRadius: 6, overflow: 'auto', maxHeight: 260, font: '12px/1.45 ui-monospace, monospace' }}>{EMBED_SNIPPET}</pre>
            <button type="button" onClick={copy} style={{ position: 'absolute', top: 6, right: 6 }}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 12, color: '#555' }}>Full API: <code>docs/web-sdk/sdk-api.md</code> in the repository.</p>
        </div>
      )}
    </span>
  )
}
