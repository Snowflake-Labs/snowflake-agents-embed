/**
 * Live-only helpers that talk to the PDI's Table API as the scripts' OAuth client (client credentials,
 * SN_OAUTH_CLIENT_ID / SN_OAUTH_CLIENT_SECRET). Used to create fixtures and to assert what a write-back
 * actually changed. Never logs a token or a secret.
 */
import { instanceUrl } from '../load-env.js'

let cached: { token: string; until: number } | null = null

async function token(): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token
  const id = process.env.SN_OAUTH_CLIENT_ID?.trim()
  const secret = process.env.SN_OAUTH_CLIENT_SECRET?.trim()
  if (!id || !secret) throw new Error('SN_OAUTH_CLIENT_ID and SN_OAUTH_CLIENT_SECRET must be set in apps/servicenow/.env.test')
  const res = await fetch(`${instanceUrl()}/oauth_token.do`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
  })
  if (!res.ok) throw new Error(`OAuth token request failed (${res.status}); check the client and glide.oauth.inbound.client.credential.grant_type.enabled`)
  const body = (await res.json()) as { access_token: string; expires_in: number }
  cached = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 }
  return cached.token
}

export async function tableApi<T = Record<string, string>>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${instanceUrl()}/api/now/table/${path}`, {
    method,
    headers: { authorization: `Bearer ${await token()}`, accept: 'application/json', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} /api/now/table/${path.split('?')[0]} failed (${res.status})`)
  return method === 'DELETE' ? (undefined as T) : ((await res.json()) as { result: T }).result
}

export async function createIncident(shortDescription: string): Promise<string> {
  const r = await tableApi<{ sys_id: string }>('POST', 'incident', { short_description: shortDescription, priority: '4', urgency: '3', impact: '3' })
  return r.sys_id
}

export async function getRecord(table: string, sysId: string, fields: string[]): Promise<Record<string, string>> {
  return tableApi('GET', `${table}/${sysId}?sysparm_exclude_reference_link=true&sysparm_fields=${fields.join(',')}`)
}

export async function query(table: string, encoded: string, fields: string[]): Promise<Array<Record<string, string>>> {
  return tableApi('GET', `${table}?sysparm_exclude_reference_link=true&sysparm_query=${encodeURIComponent(encoded)}&sysparm_fields=${fields.join(',')}&sysparm_limit=50`)
}

/** Journal entries (work_notes / comments) on one record, newest first. */
export async function journal(sysId: string, element: 'work_notes' | 'comments'): Promise<string[]> {
  const rows = await query('sys_journal_field', `element_id=${sysId}^element=${element}^ORDERBYDESCsys_created_on`, ['value'])
  return rows.map((r) => r.value)
}

export async function deleteRecord(table: string, sysId: string): Promise<void> {
  await tableApi('DELETE', `${table}/${sysId}`).catch(() => {})
}

let incident: string | null = null

/** SN_INCIDENT_SYS_ID, or one incident created for this run. */
export async function e2eIncident(): Promise<string> {
  if (process.env.SN_INCIDENT_SYS_ID?.trim()) return process.env.SN_INCIDENT_SYS_ID.trim()
  incident ??= await createIncident(`Snowflake Agents e2e ${new Date().toISOString()}: email is down for the sales floor`)
  return incident
}
