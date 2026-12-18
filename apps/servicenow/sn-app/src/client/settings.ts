// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The page author's settings come from the URL (UI Builder iFrame properties or the portal widget's
// options), so they are untrusted: every list is clamped to the instance config from /config.

export interface InstanceConfig {
  edgeUrl: string
  authMode: string
  defaultAgent: string
  allowRecordContext: boolean
  writebackKinds: string[]
  updatableFields: Record<string, string[]>
  createTables: string[]
  user: { name?: string; locale?: string }
}

export interface PageSettings {
  table: string
  sysId: string
  agent: string
  fields: string[]
  kinds: string[]
  updatable: string[]
  create: string[]
  surface: 'workspace' | 'portal'
  surfaceName: string
  workspace: string
  portal: string
  theme?: 'light' | 'dark'
}

export const NAME = /^[a-z][a-z0-9_]{0,79}$/
export const SYS_ID = /^[0-9a-f]{32}$/
const SEGMENT = /^[a-z0-9][a-z0-9_-]{0,40}$/

const csv = (v: string | null): string[] =>
  [...new Set((v ?? '').split(',').map((s) => s.trim()).filter(Boolean))]

/** The record a Workspace record page shows, from its URL: /now/<workspace>/record/<table>/<sys_id>[/...]. */
export function recordFromPath(path: string): { workspace: string; table: string; sysId: string } | null {
  const m = /^\/now\/([a-z0-9][a-z0-9_-]{0,40})\/record\/([a-z][a-z0-9_]{0,79})\/([0-9a-f]{32})(?:\/|$)/.exec(path)
  return m ? { workspace: m[1], table: m[2], sysId: m[3] } : null
}

/**
 * `search` is this page's query (the author's settings). `parentPath` is the framing Workspace page's path:
 * UI Builder's iFrame component uses a fixed URL, so on a record page the record comes from the Workspace URL.
 */
export function readSettings(search: string, parentPath = ''): PageSettings {
  const q = new URLSearchParams(search)
  const fromParent = recordFromPath(parentPath)
  const table = q.get('table') ?? fromParent?.table ?? ''
  const sysId = (q.get('sys_id') ?? fromParent?.sysId ?? '').toLowerCase()
  const workspace = q.get('ws') ?? fromParent?.workspace ?? 'sow'
  const portal = q.get('portal') ?? 'esc'
  const theme = q.get('theme')
  return {
    table: NAME.test(table) ? table : '',
    sysId: SYS_ID.test(sysId) ? sysId : '',
    agent: (q.get('agent') ?? '').slice(0, 255),
    fields: csv(q.get('fields')).filter((f) => NAME.test(f)).slice(0, 25),
    kinds: csv(q.get('kinds')),
    updatable: csv(q.get('updatable')).filter((f) => NAME.test(f)),
    create: csv(q.get('create')).filter((t) => NAME.test(t)),
    surface: q.get('surface') === 'portal' ? 'portal' : 'workspace',
    surfaceName: (q.get('surface_name') ?? '').slice(0, 80),
    workspace: SEGMENT.test(workspace) ? workspace : 'sow',
    portal: SEGMENT.test(portal) ? portal : 'esc',
    ...(theme === 'dark' || theme === 'light' ? { theme } : {}),
  }
}

/** A bare https origin, else ''. */
export function edgeOrigin(value: string): string {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !u.username && !u.password && u.origin === value.replace(/\/$/, '') ? u.origin : ''
  } catch {
    return ''
  }
}

/** Author kinds ∩ instance ceiling; updatable fields ∩ the instance allowlist for this table. */
export function effectiveSettings(page: PageSettings, cfg: InstanceConfig) {
  const kinds = page.kinds.filter((k) => cfg.writebackKinds.includes(k))
  const tableFields = cfg.updatableFields[page.table] ?? []
  return {
    agentFqn: page.agent || cfg.defaultAgent || undefined,
    allowWriteback: kinds.length > 0,
    writebackKinds: kinds,
    updatableFields: page.updatable.filter((f) => tableFields.includes(f)),
    createTables: page.create.filter((t) => cfg.createTables.includes(t)),
  }
}

/** Where navigation actions land: the workspace record/list routes, or the portal form page. */
export function navigationUrl(action: Record<string, unknown>, page: PageSettings): string | null {
  const table = String(action.table ?? '')
  if (!NAME.test(table)) return null
  if (action.action === 'openRecord') {
    const sysId = String(action.sysId ?? '')
    if (!SYS_ID.test(sysId)) return null
    return page.surface === 'portal'
      ? `/${page.portal}?id=form&table=${table}&sys_id=${sysId}`
      : `/now/${page.workspace}/record/${table}/${sysId}`
  }
  if (action.action === 'openList') {
    const query = typeof action.query === 'string' ? action.query : ''
    const list = `${table}_list.do${query ? `?sysparm_query=${encodeURIComponent(query)}` : ''}`
    return page.surface === 'portal'
      ? `/${page.portal}?id=list&table=${table}${query ? `&filter=${encodeURIComponent(query)}` : ''}`
      : `/now/nav/ui/classic/params/target/${encodeURIComponent(list)}`
  }
  return null
}
