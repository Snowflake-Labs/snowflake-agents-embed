import { vi } from 'vitest'
import type { ForgeApi, ForgeContext, RemoteReply } from '../host/forge.js'

export type JiraRoute = (init: { method: string; body?: unknown }) => Response | Promise<Response>

/** A scriptable ForgeApi: routes are keyed "METHOD /path" (query string included). */
export function fakeForge(opts: { context?: ForgeContext; routes?: Record<string, JiraRoute>; remote?: RemoteReply } = {}) {
  const routes = opts.routes ?? {}
  const api = {
    getContext: vi.fn(async () => opts.context ?? { extension: {} }),
    invokeRemote: vi.fn(async () => opts.remote ?? { status: 200, body: { session: 'sess', expiresIn: 570 } }),
    requestJira: vi.fn(async (path: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? 'GET'
      const route = routes[`${method} ${path}`]
      if (!route) return new Response(JSON.stringify({ errorMessages: [`no route ${method} ${path}`] }), { status: 404 })
      return route({ method, body: init.body ? JSON.parse(init.body) : undefined })
    }),
    open: vi.fn(async () => {}),
    navigate: vi.fn(async () => {}),
    enableTheme: vi.fn(async () => {}),
    submit: vi.fn(async () => {}),
  } satisfies ForgeApi
  return api
}

export const ok = (body: unknown = {}) => () => Response.json(body)
