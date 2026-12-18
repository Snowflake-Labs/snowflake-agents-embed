import { useState } from 'react'
import type { ForgeApi } from '../host/forge.js'

const MAX_JQL = 2000
const FQN = /^[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*$/

/** The dashboard gadget's edit view: the JQL whose issues the chat sees, and an optional agent. */
export function GadgetConfig({ forge, initial }: { forge: ForgeApi; initial?: Record<string, unknown> }) {
  const [jql, setJql] = useState(typeof initial?.jql === 'string' ? initial.jql : '')
  const [agentFqn, setAgentFqn] = useState(typeof initial?.agentFqn === 'string' ? initial.agentFqn : '')
  const [error, setError] = useState<string | null>(null)
  const fqnInvalid = agentFqn.trim() !== '' && !FQN.test(agentFqn.trim())

  async function save() {
    try {
      await forge.submit({ jql: jql.trim(), ...(agentFqn.trim() ? { agentFqn: agentFqn.trim() } : {}) })
    } catch {
      setError("Couldn't save the gadget. Try again in a moment.")
    }
  }

  return (
    <form className="jira-settings" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <label>
        JQL for the issues the agent sees (up to 20):
        <input type="text" value={jql} maxLength={MAX_JQL} placeholder="project = SAM1 AND status != Done" onChange={(e) => setJql(e.target.value)} />
      </label>
      <label>
        Cortex Agent (DATABASE.SCHEMA.NAME; blank uses the default):
        <input type="text" value={agentFqn} onChange={(e) => setAgentFqn(e.target.value)} />
      </label>
      {fqnInvalid && <p className="host-action-error">Use the agent's fully qualified name, DATABASE.SCHEMA.NAME.</p>}
      <button type="submit" disabled={fqnInvalid}>Save</button>
      {error && <p className="host-action-error">{error}</p>}
    </form>
  )
}
