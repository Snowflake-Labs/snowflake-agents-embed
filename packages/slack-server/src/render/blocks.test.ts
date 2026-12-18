// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import {
  actionBlocks,
  agentPickerBlocks,
  agentSelect,
  answerBlocks,
  citationsBlock,
  escapeMrkdwn,
  fallbackText,
  fullAnalysisUrl,
  homeView,
  MARKDOWN_MAX,
  markdownBlocks,
  MAX_BLOCKS,
  signInBlocks,
  suggestionBlock,
  tableBlocks,
  type Answer,
  type Block,
  type TableEvent,
} from './blocks.js'

const AGENT = 'DB.S.A'
const answer = (over: Partial<Answer> = {}): Answer => ({ text: 'Hi', citations: [], tables: [], suggestions: [], agentFqn: AGENT, ...over })
const table = (over: Partial<TableEvent> = {}): TableEvent => ({
  kind: 'table',
  rowType: [{ name: 'A' }, { name: 'B' }] as TableEvent['rowType'],
  data: [[1, null], [{ x: 1 }, '']],
  ...over,
})
const types = (b: Block[]) => b.map((x) => x.type)

describe('text', () => {
  it('escapes mrkdwn control characters', () => {
    expect(escapeMrkdwn('a<b>&c')).toBe('a&lt;b&gt;&amp;c')
  })

  it('splits long markdown at paragraph, then line, then hard boundaries', () => {
    expect(markdownBlocks('  ')).toEqual([])
    const para = `${'a'.repeat(MARKDOWN_MAX - 100)}\n\n${'b'.repeat(200)}`
    expect(markdownBlocks(para).map((b) => (b.text as string).length)).toEqual([MARKDOWN_MAX - 100, 200])
    const line = `${'a'.repeat(MARKDOWN_MAX - 100)}\n${'b'.repeat(200)}`
    expect(markdownBlocks(line)).toHaveLength(2)
    const hard = markdownBlocks('x'.repeat(MARKDOWN_MAX + 5))
    expect(hard.map((b) => (b.text as string).length)).toEqual([MARKDOWN_MAX, 5])
  })

  it('fallbackText clips and defaults', () => {
    expect(fallbackText('  ')).toBe('Answer from your Snowflake agent')
    expect(fallbackText('x'.repeat(4000))).toHaveLength(3000)
  })

  it('fallbackText escapes agent text so it cannot mention or link (S-3)', () => {
    expect(fallbackText('<!channel> <@U1> a & b <https://evil|x>')).toBe('&lt;!channel&gt; &lt;@U1&gt; a &amp; b &lt;https://evil|x&gt;')
  })
})

describe('citationsBlock', () => {
  it('links http(s) URLs and labels the rest', () => {
    expect(citationsBlock([])).toBeUndefined()
    const b = citationsBlock([
      { index: 1, docTitle: 'a|b', url: 'https://x.example.com' },
      { index: 2, docId: 'doc', url: 'javascript:alert(1)' },
      { index: 3 },
    ] as never)!
    expect((b.elements as { text: string }[]).map((e) => e.text)).toEqual(['[1] <https://x.example.com/|a¦b>', '[2] doc', '[3] Source 3'])
  })

  it('cannot be broken out of by a URL with |, < or > (S-3)', () => {
    const b = citationsBlock([
      { index: 1, docTitle: 'ok', url: 'https://x.example.com/a|<!channel>?q=<@U1>' },
      { index: 2, docTitle: 'bad', url: 'https://' },
    ] as never)!
    const [first, second] = (b.elements as { text: string }[]).map((e) => e.text)
    expect(first).toBe('[1] <https://x.example.com/a%7C%3C!channel%3E?q=%3C@U1%3E|ok>')
    expect(second).toBe('[2] bad')
  })
})

describe('tableBlocks', () => {
  it('renders a header row and cells', () => {
    const [t] = tableBlocks(table())
    expect(t!.type).toBe('table')
    const rows = t!.rows as { text: string }[][]
    expect(rows.map((r) => r.map((c) => c.text))).toEqual([['A', 'B'], ['1', ' '], ['{"x":1}', ' ']])
  })

  it('adds a title and a clipping note', () => {
    const many = Array.from({ length: 25 }, (_, i) => [i])
    const cols = Array.from({ length: 22 }, (_, i) => ({ name: `c${i}` })) as TableEvent['rowType']
    const b = tableBlocks(table({ title: 'T', rowType: cols, data: many, numRows: 100 }))
    expect(types(b)).toEqual(['section', 'table', 'context'])
    expect(JSON.stringify(b[2])).toContain('Showing 20 of 100 rows, first 20 of 22 columns.')
    expect(tableBlocks(table({ rowType: [] }))).toEqual([])
  })
})

describe('actions', () => {
  it('fullAnalysisUrl', () => {
    expect(fullAnalysisUrl(undefined, { agentFqn: AGENT })).toBeUndefined()
    expect(fullAnalysisUrl('https://e.example.com', { agentFqn: AGENT, threadId: 4 })).toBe('https://e.example.com/?agent=DB.S.A&thread=4')
  })

  it('suggestionBlock filters blank and oversized questions', () => {
    expect(suggestionBlock([' ', 'x'.repeat(2001)])).toBeUndefined()
    const b = suggestionBlock(['a', 'b', 'c', 'd'])!
    expect((b.elements as { action_id: string }[]).map((e) => e.action_id)).toEqual(['suggest_0', 'suggest_1', 'suggest_2'])
  })

  it('actionBlocks carries the feedback ref and the full-analysis link', () => {
    const b = actionBlocks(answer({ suggestions: ['q'], threadId: 9 }), 'https://e.example.com')
    expect(types(b)).toEqual(['actions', 'actions'])
    const els = b[1]!.elements as { value?: string; url?: string }[]
    expect(JSON.parse(els[0]!.value!)).toEqual({ t: 9, f: AGENT })
    expect(els[2]!.url).toContain('thread=9')
    expect((actionBlocks(answer())[0]!.elements as unknown[]).length).toBe(2)
  })
})

describe('answerBlocks', () => {
  it('composes text, citations, first table, notes and actions', () => {
    const b = answerBlocks(answer({ citations: [{ index: 1 }] as never, tables: [table(), table()], truncated: true }))
    expect(types(b)).toEqual(['markdown', 'context', 'table', 'context', 'context', 'actions'])
    expect(JSON.stringify(b)).toContain('1 more table(s)')
    expect(JSON.stringify(b)).toContain('cut short')
  })

  it('omits text for a streamed message and defaults empty text', () => {
    expect(types(answerBlocks(answer(), undefined, { omitText: true }))).toEqual(['actions'])
    expect(JSON.stringify(answerBlocks(answer({ text: '' })))).toContain('no text')
    expect(types(answerBlocks(answer({ text: '', tables: [table()] })))).toEqual(['table', 'actions'])
  })

  it('never exceeds 50 blocks', () => {
    const text = Array.from({ length: 60 }, () => 'p'.repeat(MARKDOWN_MAX - 10)).join('\n\n')
    expect(answerBlocks(answer({ text })).length).toBe(MAX_BLOCKS)
  })
})

describe('sign-in, agents, home', () => {
  const agents = [
    { fqn: 'DB.S.A', displayName: 'A', description: 'desc' },
    { fqn: 'DB.S.B' },
  ] as never

  it('signInBlocks', () => {
    const b = signInBlocks('https://e.example.com/link', 'a<b')
    expect((b[0]!.text as { text: string }).text).toBe('a&lt;b')
    expect(JSON.stringify(b[1])).toContain('https://e.example.com/link')
  })

  it('agentSelect marks the current agent case-insensitively', () => {
    const s = agentSelect(agents, 'db.s.b')
    expect((s.initial_option as { value: string }).value).toBe('DB.S.B')
    expect(agentSelect(agents).initial_option).toBeUndefined()
    expect((s.options as Record<string, unknown>[])[0]!.description).toBeDefined()
    expect(JSON.stringify(agentPickerBlocks([]))).toContain('No agents')
  })

  it('homeView: sign-in, prompt or picker with actions', () => {
    const signedOut = homeView({ agents, perUser: true, signedIn: false, signInUrl: 'https://e.example.com/l' })
    expect(JSON.stringify(signedOut)).toContain('Sign in to Snowflake')
    expect(JSON.stringify(homeView({ agents, perUser: true, signedIn: false }))).toContain('Send me a message')
    const per = homeView({ agents, perUser: true, signedIn: true, edgePublicUrl: 'https://e.example.com' })
    expect(JSON.stringify(per)).toContain('sign_out')
    expect(JSON.stringify(per)).toContain('Open the web app')
    const svc = homeView({ agents, perUser: false, signedIn: true })
    expect(JSON.stringify(svc)).not.toContain('home_actions')
  })
})
