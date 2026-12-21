// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { AgentEvent } from '@snowflake-agents-embed/chat-core/api/sseParser'
import type { AgentEntry } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'

export type Citation = Extract<AgentEvent, { kind: 'annotation' }>['citation']
export type TableEvent = Extract<AgentEvent, { kind: 'table' }>
export type Block = Record<string, unknown>

export const MAX_BLOCKS = 50
export const MARKDOWN_MAX = 12_000
export const TABLE_MAX_ROWS = 20
const TABLE_MAX_COLS = 20
const CELL_MAX = 200
const CONTEXT_MAX_ELEMENTS = 10
const MAX_SUGGESTIONS = 3
const BUTTON_TEXT_MAX = 75
const BUTTON_VALUE_MAX = 2000
const OPTION_TEXT_MAX = 75
const SELECT_MAX_OPTIONS = 100

export const ACTION = {
  suggest: 'suggest',
  feedbackUp: 'feedback_up',
  feedbackDown: 'feedback_down',
  openFull: 'open_full',
  signIn: 'sign_in',
  signOut: 'sign_out',
  chooseAgent: 'choose_agent',
  openUrl: 'open_url',
  writebackDm: 'writeback_dm',
} as const

export interface Answer {
  text: string
  citations: Citation[]
  tables: TableEvent[]
  suggestions: string[]
  agentFqn: string
  threadId?: number
  /** Set when the turn hit the stream timeout before `done`. */
  truncated?: boolean
  /** One per `slack-action` block in the answer. */
  writeback?: WritebackResult[]
}

/** What became of one `slack-action` block; `url` renders as a link button. */
export interface WritebackResult {
  kind: string
  ok: boolean
  message: string
  url?: string
  label?: string
}

export const TRUNCATION_MARKER = 'This answer was cut short — the agent was still working.'

/** Escapes the three characters Slack mrkdwn treats as control characters. */
export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

function plain(text: string, max = BUTTON_TEXT_MAX): Block {
  return { type: 'plain_text', text: clip(text, max), emoji: true }
}

/** Splits on paragraph, then line, boundaries so no markdown block exceeds Slack's cap. */
export function markdownBlocks(text: string): Block[] {
  const out: Block[] = []
  let rest = text.trim()
  while (rest.length > MARKDOWN_MAX) {
    const window = rest.slice(0, MARKDOWN_MAX)
    let cut = window.lastIndexOf('\n\n')
    if (cut < MARKDOWN_MAX / 2) cut = window.lastIndexOf('\n')
    if (cut < MARKDOWN_MAX / 2) cut = MARKDOWN_MAX
    out.push({ type: 'markdown', text: rest.slice(0, cut) })
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push({ type: 'markdown', text: rest })
  return out
}

/** An http(s) URL safe inside `<url|label>`: parsed, and `|`, `<`, `>` percent-encoded so it cannot end the link. */
export function linkUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
  return u.href.replace(/\|/g, '%7C').replace(/</g, '%3C').replace(/>/g, '%3E')
}

export function citationsBlock(citations: Citation[]): Block | undefined {
  if (!citations.length) return undefined
  const shown = citations.slice(0, CONTEXT_MAX_ELEMENTS)
  const elements = shown.map((c) => {
    const label = escapeMrkdwn(clip(c.docTitle || c.docId || `Source ${c.index}`, 120))
    const url = linkUrl(c.url)
    const text = url ? `[${c.index}] <${url}|${label.replace(/\|/g, '¦')}>` : `[${c.index}] ${label}`
    return { type: 'mrkdwn', text }
  })
  return { type: 'context', elements }
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  return clip(s, CELL_MAX) || ' '
}

/** A Block Kit table (header row plus up to 20 rows) and a "Showing N of M" note when clipped. */
export function tableBlocks(t: TableEvent): Block[] {
  const cols = t.rowType.slice(0, TABLE_MAX_COLS)
  if (!cols.length) return []
  const rows = t.data.slice(0, TABLE_MAX_ROWS)
  const raw = (s: string) => ({ type: 'raw_text', text: s || ' ' })
  const blocks: Block[] = []
  if (t.title) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*${escapeMrkdwn(clip(t.title, 200))}*` } })
  blocks.push({
    type: 'table',
    rows: [cols.map((c) => raw(clip(c.name, CELL_MAX))), ...rows.map((r) => cols.map((_, i) => raw(cellText(r[i]))))],
  })
  const total = Math.max(t.numRows ?? 0, t.data.length)
  if (total > rows.length || t.rowType.length > cols.length) {
    const colNote = t.rowType.length > cols.length ? `, first ${cols.length} of ${t.rowType.length} columns` : ''
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `Showing ${rows.length} of ${total} rows${colNote}.` }] })
  }
  return blocks
}

export function fullAnalysisUrl(edgePublicUrl: string | undefined, a: { threadId?: number; agentFqn: string }): string | undefined {
  if (!edgePublicUrl) return undefined
  const p = new URLSearchParams({ agent: a.agentFqn })
  if (a.threadId) p.set('thread', String(a.threadId))
  return `${edgePublicUrl}/?${p.toString()}`
}

export interface FeedbackRef { t?: number; f: string }

/** Follow-up / starter questions as buttons; clicking one asks it (action_id `suggest_<i>`). */
export function suggestionBlock(questions: string[], max = MAX_SUGGESTIONS): Block | undefined {
  const shown = questions.filter((s) => s.trim() && s.length <= BUTTON_VALUE_MAX).slice(0, max)
  if (!shown.length) return undefined
  return {
    type: 'actions',
    block_id: 'suggestions',
    elements: shown.map((s, i) => ({ type: 'button', action_id: `${ACTION.suggest}_${i}`, text: plain(s), value: s })),
  }
}

export function actionBlocks(a: Answer, edgePublicUrl?: string): Block[] {
  const blocks: Block[] = []
  const suggestions = suggestionBlock(a.suggestions)
  if (suggestions) blocks.push(suggestions)
  const ref = JSON.stringify({ ...(a.threadId ? { t: a.threadId } : {}), f: a.agentFqn } satisfies FeedbackRef)
  const elements: Block[] = [
    { type: 'button', action_id: ACTION.feedbackUp, text: plain('👍'), value: ref },
    { type: 'button', action_id: ACTION.feedbackDown, text: plain('👎'), value: ref },
  ]
  const url = fullAnalysisUrl(edgePublicUrl, a)
  if (url) elements.push({ type: 'button', action_id: ACTION.openFull, text: plain('Open full analysis'), url })
  blocks.push({ type: 'actions', block_id: 'answer_actions', elements })
  return blocks
}

/**
 * The final answer message. Slack allows one table block per message, so later tables are
 * left to the full analysis. Never exceeds 50 blocks: text is trimmed first.
 */
export function answerBlocks(a: Answer, edgePublicUrl?: string, opts: { omitText?: boolean } = {}): Block[] {
  const tail: Block[] = []
  const cites = citationsBlock(a.citations)
  if (cites) tail.push(cites)
  if (a.tables[0]) tail.push(...tableBlocks(a.tables[0]))
  if (a.tables.length > 1) {
    tail.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `${a.tables.length - 1} more table(s) in the full analysis.` }] })
  }
  if (a.truncated) tail.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `_${TRUNCATION_MARKER}_` }] })
  tail.push(...writebackResultBlocks(a.writeback))
  tail.push(...actionBlocks(a, edgePublicUrl))
  // A streamed message already shows the text; its stopStream blocks carry only the tail.
  if (opts.omitText) return tail
  const text = markdownBlocks(a.text || (a.tables.length || a.writeback?.length ? '' : '_The agent returned no text._'))
  return [...text.slice(0, MAX_BLOCKS - tail.length), ...tail]
}

/** Write-back outcomes: a context line per result, then any link buttons. */
export function writebackResultBlocks(results: WritebackResult[] = []): Block[] {
  if (!results.length) return []
  const blocks: Block[] = []
  const lines = results
    .filter((r) => r.message)
    .slice(0, CONTEXT_MAX_ELEMENTS)
    .map((r) => ({ type: 'mrkdwn', text: r.ok ? `:white_check_mark: ${r.message}` : `:no_entry_sign: Not applied (${r.kind}): ${r.message}` }))
  if (lines.length) blocks.push({ type: 'context', block_id: 'writeback_results', elements: lines })
  const links = results.filter((r) => r.ok && r.url).slice(0, 5)
  if (links.length) {
    blocks.push({
      type: 'actions',
      block_id: 'writeback_links',
      elements: links.map((r, i) => ({ type: 'button', action_id: `${ACTION.openUrl}_${i}`, text: plain(r.label || 'Open'), url: r.url })),
    })
  }
  return blocks
}

/** Notification / screen-reader fallback for a blocks message. */
export function fallbackText(text: string): string {
  // Agent text is untrusted: escaped, so `<!channel>` or `<@U…>` in it cannot ping anyone.
  return escapeMrkdwn(clip(text.trim() || 'Answer from your Snowflake agent', 3000))
}

export function signInBlocks(url: string, why = 'Sign in to Snowflake so the agent can answer as you.'): Block[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: escapeMrkdwn(why) } },
    {
      type: 'actions',
      block_id: 'sign_in',
      elements: [{ type: 'button', action_id: ACTION.signIn, style: 'primary', text: plain('Sign in to Snowflake'), url }],
    },
  ]
}

export function agentSelect(agents: AgentEntry[], current?: string): Block {
  const options = agents.slice(0, SELECT_MAX_OPTIONS).map((a) => ({
    text: plain(a.displayName || a.fqn, OPTION_TEXT_MAX),
    value: a.fqn,
    ...(a.description ? { description: plain(a.description, OPTION_TEXT_MAX) } : {}),
  }))
  const initial = options.find((o) => o.value.toUpperCase() === current?.toUpperCase())
  return {
    type: 'static_select',
    action_id: ACTION.chooseAgent,
    placeholder: plain('Choose an agent'),
    options,
    ...(initial ? { initial_option: initial } : {}),
  }
}

export function agentPickerBlocks(agents: AgentEntry[], current?: string): Block[] {
  if (!agents.length) return [{ type: 'section', text: { type: 'mrkdwn', text: 'No agents are available to you.' } }]
  return [
    { type: 'section', text: { type: 'mrkdwn', text: 'Which agent should answer your questions?' }, accessory: agentSelect(agents, current) },
  ]
}

export const HELP_TEXT = [
  '*Snowflake Agents* — ask a question in a DM, mention me in a channel, or use `/snowflake <question>`.',
  '• `/snowflake help` — this message',
  '• `/snowflake agents` — choose your agent',
  '• `/snowflake starters` — sample questions for your agent',
  '• `/snowflake channel-agent <db.schema.agent>` — set this channel’s default agent (admins)',
  '• `/snowflake writeback <actions|all|off>` — let the agent act in this conversation (admins in channels)',
  '• `/snowflake signout` — unlink your Snowflake account',
].join('\n')

export function homeView(opts: {
  agents: AgentEntry[]
  current?: string
  perUser: boolean
  signedIn: boolean
  signInUrl?: string
  edgePublicUrl?: string
  /** Set when the admin ceiling allows write-back: whether it is on for this user's DMs. */
  dmWriteback?: { on: boolean; kinds: readonly string[] }
}): Block {
  const blocks: Block[] = [
    { type: 'header', text: plain('Snowflake Agents', 150) },
    { type: 'section', text: { type: 'mrkdwn', text: HELP_TEXT } },
    { type: 'divider' },
  ]
  if (opts.perUser && !opts.signedIn) {
    blocks.push(...(opts.signInUrl ? signInBlocks(opts.signInUrl) : [{ type: 'section', text: { type: 'mrkdwn', text: 'Send me a message to sign in to Snowflake.' } }]))
  } else {
    blocks.push(...agentPickerBlocks(opts.agents, opts.current))
    const elements: Block[] = []
    if (opts.edgePublicUrl) elements.push({ type: 'button', action_id: ACTION.openFull, text: plain('Open the web app'), url: opts.edgePublicUrl })
    if (opts.perUser) elements.push({ type: 'button', action_id: ACTION.signOut, text: plain('Sign out of Snowflake'), value: 'signout' })
    if (elements.length) blocks.push({ type: 'actions', block_id: 'home_actions', elements })
    if (opts.dmWriteback) blocks.push(...dmWritebackBlocks(opts.dmWriteback))
  }
  return { type: 'home', blocks }
}

function dmWritebackBlocks(w: { on: boolean; kinds: readonly string[] }): Block[] {
  const state = w.on ? `on (${w.kinds.join(', ')})` : 'off'
  return [
    { type: 'divider' },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `*Write-back in DMs* is ${state}. When on, the agent can post, schedule and create canvases for you here.` },
      accessory: {
        type: 'button',
        action_id: ACTION.writebackDm,
        text: plain(w.on ? 'Turn off' : 'Turn on'),
        value: w.on ? 'off' : 'on',
        ...(w.on ? {} : { style: 'primary' }),
      },
    },
  ]
}
