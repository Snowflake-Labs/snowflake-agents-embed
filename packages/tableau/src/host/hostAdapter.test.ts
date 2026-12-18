import { describe, it, expect, vi, afterEach } from 'vitest'
import { tableauHostAdapter, setTableauOnUnauthorized, setTableauDirectMode } from './hostAdapter'

afterEach(() => {
  vi.unstubAllGlobals()
  setTableauDirectMode(false)
})

describe('tableauHostAdapter', () => {
  it('sends no credential headers without a token', () => {
    const headers = tableauHostAdapter.headers(undefined)
    expect(headers.Authorization).toBeUndefined()
    expect(headers['X-User-Access-Token']).toBeUndefined()
    expect(headers['X-Edge-Session']).toBeUndefined()
  })

  it('behind the edge sends only the edge session, never a Snowflake credential or X-Agents-Session', () => {
    const headers = tableauHostAdapter.headers('session-handle')
    expect(headers['X-Edge-Session']).toBe('session-handle')
    expect(headers.Authorization).toBeUndefined()
    expect(headers['X-User-Access-Token']).toBeUndefined()
    expect(headers['X-Agents-Session']).toBeUndefined()
  })

  it('in direct mode (no edge) sends the OAuth sid as X-User-Access-Token', () => {
    setTableauDirectMode(true)
    const headers = tableauHostAdapter.headers('sid')
    expect(headers['X-User-Access-Token']).toBe('sid')
    expect(headers['X-Edge-Session']).toBeUndefined()
  })

  it('merges extra headers without dropping the session header', () => {
    const headers = tableauHostAdapter.headers('tok', { Accept: 'text/event-stream' })
    expect(headers.Accept).toBe('text/event-stream')
    expect(headers['X-Edge-Session']).toBe('tok')
  })

  it('baseUrl is always empty — single-origin means every call is a relative /api/... path', () => {
    expect(tableauHostAdapter.baseUrl()).toBe('')
  })

  it('telemetry POSTs to /api/telemetry with the event and fields, swallowing failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    tableauHostAdapter.telemetry!('tok', 'agent_run', { ttftMs: 200 })
    await Promise.resolve()
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/telemetry')
    expect(JSON.parse(opts.body)).toEqual({ event: 'agent_run', fields: { ttftMs: 200 } })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    expect(() => tableauHostAdapter.telemetry!('tok', 'agent_run', {})).not.toThrow()
  })

  it('onUnauthorized forwards to the handler installed by useTableauAuth', async () => {
    expect(await tableauHostAdapter.onUnauthorized!()).toBeNull()
    setTableauOnUnauthorized(async () => 'fresh')
    expect(await tableauHostAdapter.onUnauthorized!()).toBe('fresh')
    setTableauOnUnauthorized(undefined)
    expect(await tableauHostAdapter.onUnauthorized!()).toBeNull()
  })

  it('openExternalUrl opens an https URL in a new tab', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    tableauHostAdapter.openExternalUrl!('https://acct.snowflakecomputing.com/oauth/start')
    expect(open).toHaveBeenCalledWith(
      'https://acct.snowflakecomputing.com/oauth/start',
      '_blank',
      'noopener,noreferrer',
    )
  })

  it('openExternalUrl ignores a non-https URL', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    tableauHostAdapter.openExternalUrl!('javascript:alert(1)')
    expect(open).not.toHaveBeenCalled()
  })
})
