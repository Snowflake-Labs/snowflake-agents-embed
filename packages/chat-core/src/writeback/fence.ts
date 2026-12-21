import type { AdminCeiling } from './adminCeiling.js'

/** A parsed write-back fence: the kind plus the host's own fields. */
export interface WritebackAction {
  action: string
  [field: string]: unknown
}

export type ParseResult<A extends WritebackAction = WritebackAction> =
  | { ok: true; action: A }
  | { ok: false; error: string }

export interface WritebackRegistration<A extends WritebackAction = WritebackAction> {
  /** Markdown fence language, e.g. `tableau-action`. */
  fenceLanguage: string
  /** Every kind the host can execute. */
  kinds: readonly string[]
  execute(action: A): Promise<string>
  /** Kinds the report author enabled; defaults to all `kinds`. */
  authorKinds?(): readonly string[]
  /** Host-specific field validation; return an error string to reject. */
  normalize?(raw: Record<string, unknown>, kind: string): A | string
  /** Kinds that run without a Confirm click. Default none. */
  autoApplyKinds?: readonly string[]
  /** When true the author wants a prompt even for `autoApplyKinds`. */
  promptBeforeAuto?(): boolean
  /** The Confirm prompt for one action, e.g. what a write will change. Default `Apply <kind>?`. */
  describe?(action: A): string
}

export function parseWritebackFence<A extends WritebackAction = WritebackAction>(
  raw: string,
  reg: Pick<WritebackRegistration<A>, 'fenceLanguage' | 'kinds' | 'normalize'>,
  ceiling: AdminCeiling,
  authorKinds: readonly string[],
): ParseResult<A> {
  if (!ceiling.allowWriteback) return { ok: false, error: 'Write-back is disabled by the admin ceiling.' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: `Invalid ${reg.fenceLanguage} JSON.` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: `Invalid ${reg.fenceLanguage} JSON.` }
  }
  const rec = parsed as Record<string, unknown>
  const kind = rec.action
  if (typeof kind !== 'string' || !reg.kinds.includes(kind)) {
    return { ok: false, error: `Unsupported ${reg.fenceLanguage}.` }
  }
  if (!ceiling.writebackKinds.includes(kind) || !authorKinds.includes(kind)) {
    return { ok: false, error: `Action "${kind}" is not allowed.` }
  }
  if (!reg.normalize) return { ok: true, action: { ...rec, action: kind } as A }
  const out = reg.normalize(rec, kind)
  return typeof out === 'string' ? { ok: false, error: out } : { ok: true, action: out }
}

/** Fenced blocks of more than this many are ignored, so one answer cannot fan out actions. */
export const MAX_WRITEBACK_FENCES = 5

/**
 * Pulls ```<lang> blocks out of finished markdown, for hosts that render text rather than
 * markdown components (Slack). Returns each block body, in order, and the text without them.
 */
export function extractWritebackFences(markdown: string, lang: string): { bodies: string[]; text: string } {
  const esc = lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp('(^|\\n)[ \\t]*(`{3,}|~{3,})[ \\t]*' + esc + '[ \\t]*\\n([\\s\\S]*?)\\n[ \\t]*\\2[ \\t]*(?=\\n|$)', 'g')
  const bodies: string[] = []
  const text = markdown.replace(re, (_m, lead: string, _f: string, body: string) => {
    if (bodies.length < MAX_WRITEBACK_FENCES) bodies.push(body.trim())
    return lead
  })
  return { bodies, text: text.replace(/\n{3,}/g, '\n\n').trim() }
}
