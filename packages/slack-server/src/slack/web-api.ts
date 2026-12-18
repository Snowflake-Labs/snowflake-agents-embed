// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string, readonly status?: number) {
    super(`Slack ${method} failed: ${code}`)
    this.name = 'SlackApiError'
  }
}

export function slackErrorCode(err: unknown): string | undefined {
  return err instanceof SlackApiError ? err.code : undefined
}

export interface SlackClientOptions {
  token: string
  fetch?: FetchLike
  sleep?: (ms: number) => Promise<void>
  baseUrl?: string
  timeoutMs?: number
}

export interface UploadFileArgs {
  channel: string
  threadTs?: string
  filename: string
  title?: string
  altText?: string
  bytes: Uint8Array
}

export interface SlackClient {
  call<T = Record<string, unknown>>(method: string, args?: Record<string, unknown>, token?: string): Promise<T>
  /** POST to an interactivity/command response_url (only https://hooks.slack.com/ is accepted). */
  respond(responseUrl: string, body: Record<string, unknown>): Promise<void>
  uploadFile(args: UploadFileArgs): Promise<string | undefined>
}

const MAX_429_RETRIES = 2
const MAX_RETRY_AFTER_S = 30

/** Slack accepts form encoding for every method; non-string values go as JSON. */
function formBody(args: Record<string, unknown>): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue
    p.set(k, typeof v === 'string' ? v : JSON.stringify(v))
  }
  return p.toString()
}

export function isSlackHookUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && !u.username && !u.password && !u.port
  } catch {
    return false
  }
}

function isSlackUploadUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && u.hostname === 'files.slack.com' && !u.username && !u.password && !u.port
  } catch {
    return false
  }
}

export function createSlackClient(opts: SlackClientOptions): SlackClient {
  const doFetch = opts.fetch ?? ((i, init) => fetch(i, init))
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = opts.baseUrl ?? 'https://slack.com/api'
  const timeoutMs = opts.timeoutMs ?? 10_000

  async function call<T>(method: string, args: Record<string, unknown> = {}, token = opts.token): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(`${base}/${method}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        },
        body: formBody(args),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        const after = Math.min(Math.max(Number(res.headers.get('Retry-After')) || 1, 1), MAX_RETRY_AFTER_S)
        await res.body?.cancel().catch(() => {})
        await sleep(after * 1000)
        continue
      }
      let data: { ok?: boolean; error?: string } & Record<string, unknown>
      try {
        data = (await res.json()) as typeof data
      } catch {
        throw new SlackApiError(method, `http_${res.status}`, res.status)
      }
      if (!data.ok) throw new SlackApiError(method, data.error ?? `http_${res.status}`, res.status)
      return data as T
    }
  }

  async function respond(responseUrl: string, body: Record<string, unknown>): Promise<void> {
    if (!isSlackHookUrl(responseUrl)) throw new SlackApiError('response_url', 'invalid_response_url')
    const res = await doFetch(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    await res.body?.cancel().catch(() => {})
    if (!res.ok) throw new SlackApiError('response_url', `http_${res.status}`, res.status)
  }

  // files.uploadV2 is three calls: reserve an upload URL, POST the bytes, then share the file.
  async function uploadFile(a: UploadFileArgs): Promise<string | undefined> {
    const reserved = await call<{ upload_url?: string; file_id?: string }>('files.getUploadURLExternal', {
      filename: a.filename,
      length: String(a.bytes.byteLength),
      ...(a.altText ? { alt_txt: a.altText.slice(0, 1000) } : {}),
    })
    if (!reserved.upload_url || !reserved.file_id || !isSlackUploadUrl(reserved.upload_url)) {
      throw new SlackApiError('files.getUploadURLExternal', 'invalid_upload_url')
    }
    const put = await doFetch(reserved.upload_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: a.bytes as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(timeoutMs),
    })
    await put.body?.cancel().catch(() => {})
    if (!put.ok) throw new SlackApiError('files.upload', `http_${put.status}`, put.status)
    await call('files.completeUploadExternal', {
      files: [{ id: reserved.file_id, title: a.title ?? a.filename }],
      channel_id: a.channel,
      ...(a.threadTs ? { thread_ts: a.threadTs } : {}),
    })
    return reserved.file_id
  }

  return { call, respond, uploadFile }
}
