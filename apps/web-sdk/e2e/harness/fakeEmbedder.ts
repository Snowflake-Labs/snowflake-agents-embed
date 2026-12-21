// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The embedding page: it loads the edge's real UMD sdk.js and mounts the chat like a customer page would.
// Everything it sees (token requests, actions, events) is recorded on window for the specs.

export interface EmbedderConfig {
  edgeUrl: string
  /** Mount options other than callbacks (agent, context, allowedActions, theme, ...). */
  mount: Record<string, unknown>
  /** getToken replies in order (the last repeats). `none` omits getToken; `reject` throws. */
  tokens: string[] | 'none' | 'reject'
  /** Per action kind: the `{ok:false, message}` the page answers with. */
  actionErrors?: Record<string, string>
}

/** Runs in the page, serialized with toString(); keep it self-contained. */
export function embedderScript(): void {
  const w = window as any
  const cfg = w.__cfg as EmbedderConfig
  w.__tokenCalls = 0
  w.__actions = []
  w.__events = []
  const opts: Record<string, unknown> = { ...cfg.mount, edgeUrl: cfg.edgeUrl }
  if (cfg.tokens === 'reject') {
    opts.getToken = async () => { w.__tokenCalls += 1; throw new Error('portal session expired') }
  } else if (cfg.tokens !== 'none') {
    const list = cfg.tokens
    opts.getToken = async () => {
      const t = list[Math.min(w.__tokenCalls, list.length - 1)]
      w.__tokenCalls += 1
      return { token: t, expiresIn: 900 }
    }
  }
  opts.onAction = async (action: { kind: string }) => {
    w.__actions.push(action)
    const err = cfg.actionErrors?.[action.kind]
    return err ? { ok: false, message: err } : { ok: true, message: `Applied ${action.kind}` }
  }
  const chat = w.SnowflakeAgents.mount('#chat', opts)
  w.__chat = chat
  for (const name of ['ready', 'error', 'authError', 'action', 'threadChange', 'agentChange']) {
    chat.on(name, (detail: unknown) => w.__events.push({ name, detail }))
  }
}
