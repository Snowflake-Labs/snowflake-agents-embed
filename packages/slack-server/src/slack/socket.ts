// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { errMsg } from '../bot/deps.js'
import type { Dispatcher, Inbound } from '../bot/dispatch.js'
import type { Schedule } from '../routes/webhooks.js'
import type { SlackClient } from './web-api.js'

const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000]

/** The subset of the WHATWG WebSocket this client uses (Node 22+ has it globally). */
export interface SocketLike {
  send(data: string): void
  close(): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown }) => void): void
}

interface Envelope {
  envelope_id?: string
  type?: string
  payload?: unknown
}

function inbound(env: Envelope): Inbound | undefined {
  const p = env.payload as Record<string, unknown> | undefined
  if (!p) return undefined
  if (env.type === 'events_api') return { kind: 'event', body: p }
  if (env.type === 'slash_commands') return { kind: 'command', body: p as Record<string, string> }
  if (env.type === 'interactive') return { kind: 'interaction', body: p }
  return undefined
}

export interface SocketModeOptions {
  /** A client bound to the xapp- app-level token. */
  appClient: SlackClient
  dispatcher: Dispatcher
  schedule: Schedule
  connect?: (url: string) => SocketLike
  sleep?: (ms: number) => Promise<void>
}

/**
 * Local-dev Socket Mode: Slack pushes the same payloads over a WebSocket and each envelope is
 * acked with its id. There is no edge, so there are no per-user tokens (config enforces a service mode).
 */
export function startSocketMode(opts: SocketModeOptions): { stop(): void; connected: Promise<void> } {
  const connect = opts.connect ?? ((url: string) => new WebSocket(url) as unknown as SocketLike)
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let stopped = false
  let current: SocketLike | undefined
  let attempt = 0
  let markConnected: () => void = () => {}
  const connected = new Promise<void>((r) => (markConnected = r))

  const onMessage = async (ws: SocketLike, data: unknown) => {
    let env: Envelope
    try {
      env = JSON.parse(String(data)) as Envelope
    } catch {
      return
    }
    if (env.type === 'hello') {
      attempt = 0
      markConnected()
      return
    }
    if (env.type === 'disconnect') return ws.close()
    if (!env.envelope_id) return
    const m = inbound(env)
    const ack = m ? await opts.dispatcher.dispatch(m, new Headers()) : {}
    ws.send(JSON.stringify({ envelope_id: env.envelope_id, ...(ack.body ? { payload: ack.body } : {}) }))
    if (ack.work) opts.schedule(ack.work)
  }

  const open = async (): Promise<void> => {
    while (!stopped) {
      try {
        const r = await opts.appClient.call<{ url: string }>('apps.connections.open')
        const ws = connect(r.url)
        current = ws
        await new Promise<void>((resolve) => {
          ws.addEventListener('message', (ev) => void onMessage(ws, ev.data).catch((e) => console.error(`[slack] socket message failed: ${errMsg(e)}`)))
          ws.addEventListener('close', () => resolve())
          ws.addEventListener('error', () => ws.close())
        })
      } catch (e) {
        console.warn(`[slack] socket connect failed: ${errMsg(e)}`)
      }
      if (stopped) return
      await sleep(BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)]!)
    }
  }

  void open()
  return {
    connected,
    stop() {
      stopped = true
      current?.close()
    },
  }
}
