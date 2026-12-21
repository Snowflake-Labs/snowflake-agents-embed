import { useEffect, useState } from 'react'
import { DEFAULT_CONTEXT_CONFIG, isAgentFqn, sanitizeContextConfig, type ContextConfig } from '../tableau/context.js'
import {
  DEFAULT_CEILING,
  parseAdminCeiling,
  readStoredCeiling,
  refreshAdminCeiling,
  type AdminCeiling,
} from '../tableau/adminCeiling.js'
import { WRITEBACK_KINDS, type WritebackKind } from '../tableau/writeback.js'

export { DEFAULT_CEILING, parseAdminCeiling, type AdminCeiling }

const WRITEBACK_COPY: Record<WritebackKind, { label: string; help: string; title: string }> = {
  applyFilter: {
    label: 'Apply filter',
    help: 'Change a worksheet filter to the values the agent provides.',
    title: 'Allow the agent to replace a worksheet filter.',
  },
  clearFilter: {
    label: 'Clear filter',
    help: 'Remove a worksheet filter.',
    title: 'Allow the agent to clear a worksheet filter.',
  },
  changeParameter: {
    label: 'Change parameter',
    help: 'Set a dashboard parameter.',
    title: 'Allow the agent to change a dashboard parameter.',
  },
  selectMarks: {
    label: 'Select marks',
    help: 'Highlight marks on a worksheet.',
    title: 'Allow the agent to select marks on a worksheet.',
  },
}

export function clampConfig(draft: ContextConfig, ceiling: AdminCeiling, writebackKinds: WritebackKind[]): {
  config: ContextConfig
  kinds: WritebackKind[]
} {
  const maxSummaryRows = Math.min(draft.maxSummaryRows, ceiling.maxSummaryRows)
  return {
    config: {
      ...draft,
      includeSummaryData: draft.includeSummaryData && ceiling.allowSummaryData,
      maxSummaryRows,
    },
    kinds: ceiling.allowWriteback ? writebackKinds.filter((k) => ceiling.writebackKinds.includes(k)) : [],
  }
}

export function TableauConfig({ ceiling: ceilingProp = DEFAULT_CEILING }: { ceiling?: AdminCeiling }) {
  const [ceiling, setCeiling] = useState<AdminCeiling>(() => readStoredCeiling() ?? ceilingProp)
  const [draft, setDraft] = useState<ContextConfig>({ ...DEFAULT_CONTEXT_CONFIG })
  const [kinds, setKinds] = useState<WritebackKind[]>([])
  const clamped = clampConfig(draft, ceiling, kinds)

  useEffect(() => {
    const t = (globalThis as any).tableau
    void (async () => {
      try {
        setCeiling(await refreshAdminCeiling())
      } catch { /* keep stored / DEFAULT_CEILING */ }
    })()
    void (async () => {
      try {
        const payload = await t?.extensions?.initializeDialogAsync?.()
        if (typeof payload === 'string' && payload.trim()) {
          const next = parseAdminCeiling(JSON.parse(payload))
          setCeiling((prev) => ({
            ...next,
            allowWriteback: prev.allowWriteback && next.allowWriteback,
            writebackKinds: prev.writebackKinds.filter((k) => next.writebackKinds.includes(k)),
          }))
        }
      } catch { /* config.html opened outside Tableau's dialog */ }
      const raw = t?.extensions?.settings?.get?.('agents-embed-context')
      if (!raw) return
      try {
        const parsed = sanitizeContextConfig(JSON.parse(raw)) as ContextConfig & { writebackKinds?: WritebackKind[] }
        setDraft(parsed)
        if (Array.isArray(parsed.writebackKinds)) setKinds(parsed.writebackKinds)
      } catch { /* ignore corrupt settings */ }
    })()
  }, [])

  async function save() {
    const t = (globalThis as any).tableau
    const settings = t?.extensions?.settings
    if (!settings) return
    const agentFqn = clamped.config.agentFqn.trim()
    const payload = { ...clamped.config, agentFqn: isAgentFqn(agentFqn) ? agentFqn : '', writebackKinds: clamped.kinds }
    settings.set('agents-embed-context', JSON.stringify(payload))
    await settings.saveAsync()
    t.extensions.ui.closeDialog('saved')
  }

  const summaryDisabled = !ceiling.allowSummaryData
  const writebackDisabled = !ceiling.allowWriteback

  return (
    <form className="tableau-config" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <header className="tableau-config-header">
        <h1>Configure Snowflake Agents</h1>
        <p className="help">Choose what this dashboard sends to the agent, and which write-back actions it may run.</p>
      </header>

      <div className="tableau-config-grid">
        <fieldset className="tableau-config-col">
          <legend>Context</legend>

          <label title="Include the dashboard name in the agent prompt.">
            <input type="checkbox" checked={draft.includeDashboardName} onChange={(e) => setDraft({ ...draft, includeDashboardName: e.target.checked })} />
            Dashboard name
          </label>
          <p className="help">Include the dashboard name in the agent prompt.</p>

          <label title="Include active dashboard filters in the agent prompt.">
            <input type="checkbox" checked={draft.includeFilters} onChange={(e) => setDraft({ ...draft, includeFilters: e.target.checked })} />
            Filters
          </label>
          <p className="help">Include active dashboard filters.</p>

          <label title="Include current parameter values in the agent prompt.">
            <input type="checkbox" checked={draft.includeParameters} onChange={(e) => setDraft({ ...draft, includeParameters: e.target.checked })} />
            Parameters
          </label>
          <p className="help">Include current parameter values.</p>

          <label title="Include the user's selected marks in the agent prompt.">
            <input type="checkbox" checked={draft.includeSelections} onChange={(e) => setDraft({ ...draft, includeSelections: e.target.checked })} />
            Selections
          </label>
          <p className="help">Include the user&apos;s selected marks.</p>

          <label className="stack" title="Agent this zone opens on, as DATABASE.SCHEMA.AGENT.">
            Agent
            <input
              type="text"
              placeholder="DATABASE.SCHEMA.AGENT"
              value={draft.agentFqn}
              onChange={(e) => setDraft({ ...draft, agentFqn: e.target.value })}
            />
          </label>
          <p className="help">
            {draft.agentFqn.trim() && !isAgentFqn(draft.agentFqn.trim())
              ? 'Not a valid agent name. Use DATABASE.SCHEMA.AGENT with unquoted identifiers.'
              : 'Agent the chat opens on. Leave blank for the server default.'}
          </p>

          <label className="stack" title="Extra instructions sent with every turn.">
            Notes
            <textarea value={draft.customNotes} onChange={(e) => setDraft({ ...draft, customNotes: e.target.value })} />
          </label>
          <p className="help">Extra instructions sent with every turn.</p>

          <label
            className={summaryDisabled ? 'disabled' : undefined}
            title={summaryDisabled
              ? 'Summary data is locked by the admin ceiling.'
              : 'Include worksheet summary rows in the agent prompt.'}
          >
            <input type="checkbox" disabled={summaryDisabled} checked={clamped.config.includeSummaryData} onChange={(e) => setDraft({ ...draft, includeSummaryData: e.target.checked })} />
            Summary data
          </label>
          <p className="help">
            {summaryDisabled
              ? 'Locked by the admin ceiling. An admin must allow summary data on the Tableau server.'
              : 'Include worksheet summary rows in the prompt.'}
          </p>

          <label className="stack" title={`Cap on summary rows. The admin ceiling is ${ceiling.maxSummaryRows}.`}>
            Max summary rows
            <input type="number" value={clamped.config.maxSummaryRows} max={ceiling.maxSummaryRows} onChange={(e) => setDraft({ ...draft, maxSummaryRows: Number(e.target.value) })} />
          </label>
          <p className="help">Cannot exceed the admin ceiling ({ceiling.maxSummaryRows} rows).</p>
        </fieldset>

        <fieldset disabled={writebackDisabled} className={writebackDisabled ? 'tableau-config-col disabled' : 'tableau-config-col'}>
          <legend>Write-back</legend>
          {writebackDisabled && (
            <p className="help lock">
              Write-back is locked by the admin ceiling. An admin must allow it on the Tableau server
              (TABLEAU_ALLOW_WRITEBACK / TABLEAU_WRITEBACK_KINDS or the Native App wizard).
            </p>
          )}
          {WRITEBACK_KINDS.map((k) => {
            const copy = WRITEBACK_COPY[k]
            const kindLocked = !ceiling.writebackKinds.includes(k)
            return (
              <div key={k} className="writeback-item">
                <label
                  title={kindLocked && !writebackDisabled
                    ? 'This action is not allowed by the admin ceiling.'
                    : copy.title}
                >
                  <input
                    type="checkbox"
                    checked={kinds.includes(k)}
                    disabled={kindLocked}
                    onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))}
                  />
                  {copy.label}
                </label>
                <p className="help">
                  {kindLocked && !writebackDisabled
                    ? 'This action is not allowed by the admin ceiling.'
                    : copy.help}
                </p>
              </div>
            )
          })}
        </fieldset>
      </div>

      <footer className="tableau-config-footer">
        <button type="submit">Save</button>
      </footer>
    </form>
  )
}
