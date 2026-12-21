// The one place the SPA touches @forge/bridge. Outside Jira (unit tests, the e2e harness) a fake
// stands in: tests call setForge(), and a harness build (VITE_ALLOW_FAKE_FORGE=1, never shipped)
// reads window.__fakeForge.

export interface ForgeExtension {
  type?: string
  issue?: { id?: string; key?: string; type?: string }
  project?: { id?: string; key?: string; type?: string }
  gadgetConfiguration?: Record<string, unknown>
  /** 'edit' when Jira renders a gadget's configuration form. */
  entryPoint?: string
  request?: { key?: string }
  [k: string]: unknown
}

export interface ForgeContext {
  accountId?: string
  cloudId?: string
  locale?: string
  moduleKey?: string
  extension: ForgeExtension
}

export interface RemoteReply {
  status: number
  body?: Record<string, unknown>
}

export interface ForgeApi {
  getContext(): Promise<ForgeContext>
  /** POST to the edge through the module's endpoint resolver; Forge attaches the FIT. */
  invokeRemote(path: string, body?: Record<string, unknown>): Promise<RemoteReply>
  /** A Jira REST call as the signed-in user, with the app's scopes. */
  requestJira(path: string, init?: { method?: string; body?: string }): Promise<Response>
  open(url: string): Promise<void>
  navigate(url: string): Promise<void>
  enableTheme(): Promise<void>
  /** Saves a gadget's configuration from its edit view. */
  submit(payload: Record<string, unknown>): Promise<void>
}

declare global {
  interface Window {
    __fakeForge?: ForgeApi
  }
}

async function realForge(): Promise<ForgeApi> {
  const { view, invokeRemote, requestJira, router } = await import('@forge/bridge')
  return {
    getContext: () => view.getContext() as Promise<ForgeContext>,
    invokeRemote: async (path, body) => {
      const r = await invokeRemote({ path, method: 'POST', ...(body ? { body } : {}) })
      return { status: r.status, body: r.body }
    },
    requestJira: (path, init = {}) =>
      requestJira(path as never, {
        method: init.method ?? 'GET',
        headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        ...(init.body ? { body: init.body } : {}),
      }),
    open: (url) => router.open(url),
    navigate: (url) => router.navigate(url),
    enableTheme: () => view.theme.enable(),
    submit: (payload) => view.submit(payload),
  }
}

let forge: Promise<ForgeApi> | null = null

export function getForge(): Promise<ForgeApi> {
  if (!forge) {
    const fake = import.meta.env.VITE_ALLOW_FAKE_FORGE === '1' ? window.__fakeForge : undefined
    forge = fake ? Promise.resolve(fake) : realForge()
  }
  return forge
}

/** Tests only. */
export function setForge(api: ForgeApi | null): void {
  forge = api ? Promise.resolve(api) : null
}
