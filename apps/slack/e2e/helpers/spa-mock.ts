/**
 * Browser-side /api/* mock for the Slack SPA, so error states are deterministic and credential-free.
 * The edge still serves the real SPA build and redeems the sign-in code; only the API is replaced.
 */
import type { Page, Route } from '@playwright/test'

export const MOCK_AGENTS = [
  { fqn: 'E2E_DB.AGENTS.SALES_AGENT', displayName: 'Sales Agent', description: 'Superstore sales' },
  { fqn: 'E2E_DB.AGENTS.OPS_AGENT', displayName: 'Ops Agent', description: 'Shipping and returns' },
]

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`

/** One completed assistant turn whose text is `markdown`, in the Cortex agent:run SSE format. */
export function sseBody(markdown: string): string {
  const id = Date.now()
  return [
    frame('metadata', { metadata: { role: 'user', message_id: id - 1 } }),
    frame('metadata', { metadata: { role: 'assistant', message_id: id }, sequence_number: 0 }),
    frame('response.text.delta', { content_index: 0, sequence_number: 1, text: markdown }),
    frame('response', {
      role: 'assistant', status: 'completed', schema_version: 'v2', content: [{ type: 'text', text: markdown }],
      metadata: { thread_id: 990_000_001, assistant_message_id: id, user_message_id: id - 1 }, sequence_number: 2,
    }),
    frame('done', '[DONE]'),
  ].join('')
}

/** An agent:run that fails with a Cortex error code (the SPA maps the code to its troubleshooting copy). */
export const sseError = (code: string, message: string) => frame('error', { code, message, request_id: 'req-docs' })

export interface SpaMockOptions { run?: () => string }

export async function mockSpaApi(page: Page, origin: string, opts: SpaMockOptions = {}): Promise<void> {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route((url) => url.origin === origin && url.pathname.startsWith('/api/'), (route) => {
    const p = new URL(route.request().url()).pathname
    const method = route.request().method()
    if (p === '/api/config') return json(route, { allowWriteback: false, writebackKinds: [], defaultAgentFqn: MOCK_AGENTS[0].fqn })
    if (p === '/api/agents') return json(route, MOCK_AGENTS)
    if (p === '/api/agents/sample-questions') return json(route, { questions: [] })
    if (p === '/api/agents/details') return json(route, { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    if (p === '/api/mcp/connections') return json(route, { coworkUrl: '', servers: [] })
    if (p === '/api/telemetry') return route.fulfill({ status: 204 })
    if (p === '/api/generate-title') return json(route, { title: 'Docs chat' })
    if (p === '/api/threads') return json(route, method === 'GET' ? { threads: [] } : { thread_id: 990_000_001 })
    if (p.startsWith('/api/threads/')) return json(route, { thread_id: 990_000_001, messages: [] })
    if (p === '/api/agent/run') {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: (opts.run ?? (() => sseBody('Hello.')))() })
    }
    return json(route, { error: `mock: no route for ${method} ${p}` }, 404)
  })
}
