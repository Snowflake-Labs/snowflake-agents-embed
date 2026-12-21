import { useEffect, useState } from 'react'
import type { ForgeApi } from '../host/forge.js'
import { NAVIGATION_KINDS, WRITEBACK_KINDS } from './actions.js'
import { parseSettings, SETTINGS_PROPERTY, type JiraSettings } from './context.js'

/** The kinds a project admin chooses; navigation needs only the admin ceiling, so it is not listed. */
export const PROJECT_KINDS = WRITEBACK_KINDS.filter((k) => !NAVIGATION_KINDS.includes(k))
const FQN = /^[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*$/

const LABELS: Record<string, string> = {
  addComment: 'Add comments to the current issue',
  updateFields: 'Update summary, labels, priority, due date and assignee',
  createIssue: 'Create issues and sub-tasks in this project',
  linkIssues: 'Link the current issue to another',
  transitionIssue: 'Move the current issue through the workflow',
}

const propertyPath = (projectKey: string) => `/rest/api/3/project/${encodeURIComponent(projectKey)}/properties/${SETTINGS_PROPERTY}`

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string }

/** Project settings page: writes the project property the chat reads. Jira allows the write only for project admins. */
export function SettingsPage({ forge, projectKey }: { forge: ForgeApi; projectKey?: string }) {
  const [settings, setSettings] = useState<JiraSettings>({ allowWriteback: false, writebackKinds: [] })
  const [status, setStatus] = useState<Status>({ kind: 'loading' })

  useEffect(() => {
    if (!projectKey) return
    forge
      .requestJira(propertyPath(projectKey))
      .then(async (res) => {
        // 404: nothing saved yet, so the defaults (write-back off) apply.
        if (res.ok) setSettings(parseSettings(((await res.json()) as { value?: unknown }).value))
        setStatus({ kind: 'ready' })
      })
      .catch(() => setStatus({ kind: 'error', message: "Couldn't load the settings. Reload the page to try again." }))
  }, [forge, projectKey])

  if (!projectKey) return <div className="jira-settings">Open this page from a project's settings.</div>

  const fqn = settings.agentFqn ?? ''
  const fqnInvalid = fqn !== '' && !FQN.test(fqn)
  const toggle = (kind: string, on: boolean) =>
    setSettings((s) => ({ ...s, writebackKinds: on ? [...new Set([...s.writebackKinds, kind])] : s.writebackKinds.filter((k) => k !== kind) }))

  async function save() {
    setStatus({ kind: 'saving' })
    const value = {
      allowWriteback: settings.allowWriteback,
      writebackKinds: settings.allowWriteback ? settings.writebackKinds.filter((k) => (PROJECT_KINDS as readonly string[]).includes(k)) : [],
      ...(fqn ? { agentFqn: fqn } : {}),
    }
    const res = await forge.requestJira(propertyPath(projectKey!), { method: 'PUT', body: JSON.stringify(value) }).catch(() => null)
    if (res?.ok) setStatus({ kind: 'saved' })
    else if (res?.status === 403) setStatus({ kind: 'error', message: 'Only project admins can change these settings.' })
    else setStatus({ kind: 'error', message: "Couldn't save the settings. Try again in a moment." })
  }

  const busy = status.kind === 'loading' || status.kind === 'saving'
  return (
    <form className="jira-settings" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h1>Snowflake Agents for Jira (Unofficial): {projectKey}</h1>
      <label>
        Cortex Agent for this project (DATABASE.SCHEMA.NAME; blank uses the default):
        <input type="text" value={fqn} disabled={busy} placeholder="e.g. SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT"
          onChange={(e) => setSettings((s) => ({ ...s, agentFqn: e.target.value.trim() || undefined }))} />
      </label>
      {fqnInvalid && <p className="host-action-error">Use the agent's fully qualified name, DATABASE.SCHEMA.NAME.</p>}
      <label className="jira-settings-row">
        <input type="checkbox" checked={settings.allowWriteback} disabled={busy}
          onChange={(e) => setSettings((s) => ({ ...s, allowWriteback: e.target.checked }))} />
        Let the agent change Jira in this project
      </label>
      <fieldset disabled={busy || !settings.allowWriteback}>
        {PROJECT_KINDS.map((k) => (
          <label key={k} className="jira-settings-row">
            <input type="checkbox" checked={settings.writebackKinds.includes(k)} onChange={(e) => toggle(k, e.target.checked)} />
            {LABELS[k]}
          </label>
        ))}
      </fieldset>
      <p>Changes run as the person chatting, with their Jira permissions. The Snowflake admin's ceiling can narrow these further.</p>
      <button type="submit" disabled={busy || fqnInvalid}>Save</button>
      {status.kind === 'saved' && <p className="host-action-status">Saved.</p>}
      {status.kind === 'error' && <p className="host-action-error">{status.message}</p>}
    </form>
  )
}
