// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// JSM portal guard. Portal customers share one restricted Snowflake identity, and Cortex scopes threads
// to the credential, so without this one customer could list or continue another's threads. For a
// portal request (X-Jira-Portal from the edge): only the chat's own routes, only the portal agent, and
// only threads this customer created (recorded on create, filtered on list, checked everywhere else).
import type { Context, Hono, Next } from 'hono'
import type { Config } from './config.js'
import { isPortal } from './lib/auth.js'
import type { StateStore } from './state/store.js'

const OPEN = new Set(['GET /api/config', 'GET /api/agents', 'GET /api/agents/sample-questions', 'GET /api/agents/details', 'POST /api/feedback', 'POST /api/telemetry', 'POST /api/generate-title'])
const THREAD_ID = /^\/api\/threads\/(\d{1,20})$/

const notFound = (c: Context) => c.json({ error: 'Not found' }, 404)

export function registerPortalGuard(app: Hono, opts: { config: Config; state: StateStore }): void {
  app.use('/api/*', async (c: Context, next: Next) => {
    if (c.req.header('X-Jira-Portal') === undefined) return next()
    const { config, state } = opts
    if (!config.portal || !isPortal(c, config)) return c.json({ error: 'Unauthorized' }, 401)
    const installation = c.req.header('X-Jira-Installation')
    const account = c.req.header('X-Jira-Account')
    if (!installation || !account) return c.json({ error: 'Unauthorized' }, 401)
    const route = `${c.req.method} ${c.req.path}`
    const owned = () => state.getPortalThreads(installation, account)

    if (OPEN.has(route) || (c.req.method === 'GET' && c.req.path.startsWith('/api/statements/'))) return next()

    if (route === 'GET /api/threads' || route === 'GET /api/threads/search') {
      await next()
      if (!c.res.ok) return
      const body = (await c.res.clone().json().catch(() => null)) as { threads?: { thread_id?: unknown; id?: unknown }[] } | null
      const mine = new Set(await owned())
      const threads = (body?.threads ?? []).filter((t) => mine.has(Number(t.thread_id ?? t.id)))
      c.res = c.json({ ...body, threads })
      return
    }
    if (route === 'POST /api/threads') {
      await next()
      if (!c.res.ok) return
      const created = (await c.res.clone().json().catch(() => null)) as { thread_id?: unknown; id?: unknown } | null
      const id = Number(created?.thread_id ?? created?.id)
      if (Number.isSafeInteger(id)) await state.addPortalThread(installation, account, id)
      return
    }
    const byId = THREAD_ID.exec(c.req.path)
    if (byId && ['GET', 'POST', 'DELETE'].includes(c.req.method)) {
      return (await owned()).includes(Number(byId[1])) ? next() : notFound(c)
    }
    if (route === 'POST /api/agent/run') {
      const body = (await c.req.json().catch(() => null)) as { agentFqn?: unknown; thread_id?: unknown } | null
      if (!body) return c.json({ error: 'Invalid JSON' }, 400)
      if (body.agentFqn !== config.portal.agentFqn) return c.json({ error: 'Agent not allowed', code: 'agent_forbidden' }, 403)
      if (body.thread_id !== undefined && !(await owned()).includes(Number(body.thread_id))) return notFound(c)
      return next()
    }
    return c.json({ error: 'Not available in the portal' }, 403)
  })
}
