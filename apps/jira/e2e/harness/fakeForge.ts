/**
 * Browser-side fake of @forge/bridge for the harness, read by a harness build (VITE_ALLOW_FAKE_FORGE=1)
 * from window.__fakeForge. Installed with page.addInitScript(installFakeForge, seed), so it is
 * self-contained: no imports, no closures. It implements packages/jira/src/host/forge.ts ForgeApi.
 *
 * requestJira answers from `seed.jira`, keyed "METHOD /path?query" (an exact match wins, then the path
 * without its query); a PUT to a project property updates the GET answer, like Jira. Every call is
 * recorded on window.__forgeCalls for specs to assert.
 */

export interface FakeJiraReply { status: number; body?: unknown }

export interface FakeForgeSeed {
  /** view.getContext(). */
  context: Record<string, unknown>
  /** invokeRemote('/session/forge') answer (Forge relays the edge's status and body). */
  remote: FakeJiraReply
  jira: Record<string, FakeJiraReply>
}

export interface ForgeCall {
  fn: 'getContext' | 'invokeRemote' | 'requestJira' | 'open' | 'navigate' | 'enableTheme' | 'submit'
  path?: string
  method?: string
  body?: unknown
  url?: string
}

export function installFakeForge(seed: FakeForgeSeed): void {
  const w = window as unknown as { __fakeForge: unknown; __forgeCalls: ForgeCall[] }
  const calls: ForgeCall[] = []
  const jira: Record<string, FakeJiraReply> = { ...seed.jira }
  w.__forgeCalls = calls
  const parse = (raw?: string): unknown => {
    if (raw === undefined) return undefined
    try { return JSON.parse(raw) } catch { return raw }
  }
  const respond = (r: FakeJiraReply) =>
    new Response(r.body === undefined || r.status === 204 ? null : JSON.stringify(r.body), {
      status: r.status,
      headers: { 'content-type': 'application/json' },
    })
  w.__fakeForge = {
    getContext: async () => {
      calls.push({ fn: 'getContext' })
      return JSON.parse(JSON.stringify(seed.context))
    },
    invokeRemote: async (path: string, body?: Record<string, unknown>) => {
      calls.push({ fn: 'invokeRemote', path, body })
      return JSON.parse(JSON.stringify(seed.remote))
    },
    requestJira: async (path: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? 'GET'
      const body = parse(init.body)
      calls.push({ fn: 'requestJira', path, method, body })
      if (method === 'PUT' && /\/rest\/api\/3\/project\/[^/]+\/properties\//.test(path)) {
        const reply = jira[`PUT ${path}`] ?? { status: 200 }
        if (reply.status < 300) jira[`GET ${path}`] = { status: 200, body: { key: path.split('/').pop(), value: body } }
        return respond(reply)
      }
      const reply = jira[`${method} ${path}`] ?? jira[`${method} ${path.split('?')[0]}`]
      return respond(reply ?? { status: 404, body: { errorMessages: [`harness: no route ${method} ${path}`] } })
    },
    open: async (url: string) => { calls.push({ fn: 'open', url }) },
    navigate: async (url: string) => { calls.push({ fn: 'navigate', url }) },
    enableTheme: async () => { calls.push({ fn: 'enableTheme' }) },
    submit: async (payload: Record<string, unknown>) => { calls.push({ fn: 'submit', body: payload }) },
  }
}
