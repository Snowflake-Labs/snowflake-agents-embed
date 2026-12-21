import type { Page } from '@playwright/test'

export const FAKE_HOST_ORIGIN = 'https://teams.cloud.microsoft'
export const FAKE_HOST_PATH = '/e2e-host'

export interface FakeTeamsOptions {
  /** URL of the tab to iframe, e.g. http://localhost:5173/ or https://edge.example.com/. */
  tabUrl: string
  /** Real Entra SSO token returned by authentication.getAuthToken. Omit in local-pat mode. */
  entraToken?: string
  user?: { displayName: string; userPrincipalName: string; loginHint?: string }
}

const HOST_SCRIPT = `
const cfg = JSON.parse(document.getElementById('cfg').textContent)
const frame = document.getElementById('tab')
window.__unhandled = []
const runtimeConfig = JSON.stringify({
  apiVersion: 4,
  hostVersionsInfo: {},
  isLegacyTeams: false,
  supports: { authentication: {}, pages: { config: {}, appButton: {}, tabs: {}, backStack: {}, fullTrust: {} }, dialog: {}, menus: {}, teamsCore: {}, location: {}, mail: {}, calendar: {}, people: {}, sharing: {}, chat: {}, files: {}, meeting: {}, notifications: {}, settings: {}, thirdPartyCloudStorage: {}, webStorage: {} },
})
const context = {
  app: { theme: 'default', locale: 'en-us', sessionId: 'e2e', host: { name: 'Teams', clientType: 'web', sessionId: 'e2e' }, appLaunchId: 'e2e' },
  page: { id: 'agents-tab', frameContext: 'content', isFullScreen: false, isMultiWindow: false },
  user: cfg.user,
  // legacy fields
  theme: 'default', locale: 'en-us', frameContext: 'content', hostClientType: 'web',
  userPrincipalName: cfg.user.userPrincipalName, loginHint: cfg.user.loginHint,
}
function reply(msg, args) {
  frame.contentWindow.postMessage({ id: msg.id, uuidAsString: msg.uuidAsString, uuid: msg.uuid, args }, '*')
}
window.addEventListener('message', (e) => {
  if (e.source !== frame.contentWindow) return
  const m = e.data
  if (!m || typeof m !== 'object' || typeof m.func !== 'string') return
  switch (m.func) {
    case 'initialize': return reply(m, [context, 'web', runtimeConfig, '2.0.0'])
    case 'getContext': case 'getContextV2': return reply(m, [context])
    case 'authentication.getAuthToken':
      return cfg.token ? reply(m, [true, cfg.token]) : reply(m, [false, 'no token configured'])
    case 'registerHandler': case 'registerHandlers': case 'setFrameContext': case 'initialize.ack':
    case 'appInitialization.appLoaded': case 'appInitialization.success': case 'appInitialization.expectedFailure': case 'appInitialization.failure':
      return
    default: window.__unhandled.push(m.func)
  }
})
frame.src = cfg.tabUrl
`

export function fakeHostHtml(opts: FakeTeamsOptions): string {
  const cfg = {
    tabUrl: opts.tabUrl,
    token: opts.entraToken ?? '',
    user: opts.user ?? { displayName: 'E2E User', userPrincipalName: 'e2e@example.com', loginHint: 'e2e@example.com' },
  }
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c')
  return `<!doctype html><html><head><meta charset="utf-8"><title>fake teams host</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style></head>
<body><script type="application/json" id="cfg">${json}</script>
<iframe id="tab" allow="clipboard-read; clipboard-write"></iframe>
<script>${HOST_SCRIPT}</script></body></html>`
}

/** Routes the fake host page and returns the URL to navigate to. The tab loads inside a child iframe. */
export async function installFakeTeamsHost(page: Page, opts: FakeTeamsOptions): Promise<string> {
  const url = `${FAKE_HOST_ORIGIN}${FAKE_HOST_PATH}`
  await page.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: fakeHostHtml(opts) }))
  return url
}

export async function unhandledTeamsCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __unhandled?: string[] }).__unhandled ?? [])
}
