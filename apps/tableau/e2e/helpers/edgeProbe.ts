import { request, type APIRequestContext, type Frame, type Page } from '@playwright/test'
import { OAUTH_SID_KEY, WORKER_ORIGIN } from '../load-env.js'
import { frameMatchingWorker, type Ext } from './extension.js'

export async function edgeApi(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: WORKER_ORIGIN, ignoreHTTPSErrors: true, extraHTTPHeaders: {} })
}

export function allowedOrigin(): string {
  const origin = process.env.ALLOWED_ORIGIN?.split(',')[0]?.trim()
  if (origin) return origin
  try {
    return new URL(process.env.TABLEAU_CLOUD_URL ?? '').origin
  } catch {
    return 'https://example.online.tableau.com'
  }
}

/**
 * fetch() from inside the extension frame. `withSession` mints an X-Edge-Session the way the SPA
 * does: /session/oauth with the stored sid when there is one, else /session/service. A 404 from
 * /session/* means no edge, so it falls back to sending the sid itself (direct mode).
 */
export async function fetchInFrame(
  page: Page,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; withSession?: boolean } = {},
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  const frame: Frame | undefined = frameMatchingWorker(page)
  if (!frame) throw new Error('Worker frame missing for in-frame fetch')
  return frame.evaluate(async ({ path: p, init: i, sidKey }) => {
    let auth: Record<string, string> = {}
    if (i.withSession) {
      const sid = sessionStorage.getItem(sidKey)
      const mint = await fetch(sid ? '/session/oauth' : '/session/service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sid ? { sid } : {}),
      })
      if (mint.ok) auth = { 'X-Edge-Session': ((await mint.json()) as { session: string }).session }
      else if (mint.status === 404 && sid) auth = { 'X-User-Access-Token': sid }
      else throw new Error(`edge session mint failed: ${mint.status}`)
    }
    const res = await fetch(p, {
      method: i.method ?? 'GET',
      credentials: 'same-origin',
      headers: { ...i.headers, ...auth },
      body: i.body,
    })
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => { headers[k] = v })
    return { status: res.status, body: await res.text(), headers }
  }, { path, init, sidKey: OAUTH_SID_KEY })
}

/** Ext may be a FrameLocator; prefer the live Frame for evaluate. */
export async function frameFetch(
  page: Page,
  _ext: Ext,
  path: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; withSession?: boolean },
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  return fetchInFrame(page, path, init)
}
