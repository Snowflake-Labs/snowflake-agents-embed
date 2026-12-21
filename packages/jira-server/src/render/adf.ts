// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Agent Markdown to Atlassian Document Format for bot replies, and ADF to text for reading comments.
// Covers what agents write: headings, paragraphs, bullet and numbered lists (flattened to one level),
// code fences, quotes, tables, rules, and inline bold, italic, strike, code and https links. Anything
// else stays as literal text, so nothing the agent writes can become markup Jira would act on.

export interface AdfNode {
  type: string
  text?: string
  content?: AdfNode[]
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
}

export interface AdfDoc {
  type: 'doc'
  version: 1
  content: AdfNode[]
}

/** Jira rejects comment bodies over 32 767 characters; leave room for the mention and results. */
export const MAX_MARKDOWN_CHARS = 30_000
const INLINE_RE = /(\*\*|__)(.+?)\1|~~(.+?)~~|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|(\*|_)([^*_\s][^*_]*?)\7/g

function textNode(text: string, marks?: AdfNode['marks']): AdfNode {
  return marks?.length ? { type: 'text', text, marks } : { type: 'text', text }
}

function safeHttps(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null
  } catch {
    return null
  }
}

export function inline(text: string): AdfNode[] {
  const out: AdfNode[] = []
  let last = 0
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index! > last) out.push(textNode(text.slice(last, m.index)))
    if (m[2] !== undefined) out.push(textNode(m[2], [{ type: 'strong' }]))
    else if (m[3] !== undefined) out.push(textNode(m[3], [{ type: 'strike' }]))
    else if (m[4] !== undefined) out.push(textNode(m[4], [{ type: 'code' }]))
    else if (m[5] !== undefined) {
      const href = safeHttps(m[6])
      out.push(href ? textNode(m[5], [{ type: 'link', attrs: { href } }]) : textNode(m[0]))
    } else out.push(textNode(m[8], [{ type: 'em' }]))
    last = m.index! + m[0].length
  }
  if (last < text.length) out.push(textNode(text.slice(last)))
  // Merge neighbouring plain runs (a rejected link leaves its pieces as literal text).
  return out.filter((n) => n.text).reduce<AdfNode[]>((acc, n) => {
    const prev = acc.at(-1)
    if (prev && !prev.marks && !n.marks) prev.text += n.text!
    else acc.push({ ...n })
    return acc
  }, [])
}

const paragraph = (text: string): AdfNode => ({ type: 'paragraph', content: inline(text) })
const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
const isTableRule = (row: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(row)

export function markdownToAdf(markdown: string): AdfDoc {
  const lines = markdown.slice(0, MAX_MARKDOWN_CHARS).replace(/\r\n?/g, '\n').split('\n')
  const content: AdfNode[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) content.push(paragraph(para.join(' ')))
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i])
      content.push({ type: 'codeBlock', ...(fence[2] ? { attrs: { language: fence[2] } } : {}), content: body.length ? [{ type: 'text', text: body.join('\n') }] : [] })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      content.push({ type: 'heading', attrs: { level: heading[1].length }, content: inline(heading[2].trim()) })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      content.push({ type: 'rule' })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      flush()
      const header = cells(line)
      const rows: string[][] = []
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]))
      i--
      const row = (values: string[], cellType: string): AdfNode => ({
        type: 'tableRow',
        content: header.map((_, c) => ({ type: cellType, content: [paragraph(values[c] ?? '')] })),
      })
      content.push({ type: 'table', content: [row(header, 'tableHeader'), ...rows.map((r) => row(r, 'tableCell'))] })
      continue
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || ordered) {
      flush()
      const type = bullet ? 'bulletList' : 'orderedList'
      const re = bullet ? /^\s*[-*+]\s+(.*)$/ : /^\s*\d+[.)]\s+(.*)$/
      const items: AdfNode[] = []
      for (; i < lines.length; i++) {
        const m = re.exec(lines[i])
        if (!m) break
        items.push({ type: 'listItem', content: [paragraph(m[1])] })
      }
      i--
      content.push({ type, content: items })
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      const body: string[] = []
      for (; i < lines.length; i++) {
        const m = /^\s*>\s?(.*)$/.exec(lines[i])
        if (!m) break
        body.push(m[1])
      }
      i--
      content.push({ type: 'blockquote', content: [paragraph(body.join(' '))] })
      continue
    }
    if (!line.trim()) flush()
    else para.push(line.trim())
  }
  flush()
  return { type: 'doc', version: 1, content }
}

export function mention(accountId: string): AdfNode {
  return { type: 'mention', attrs: { id: accountId } }
}

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'panel', 'rule'])

/** Plain text of an ADF document. Mentions of `skipMentionId` (the app itself) are left out. */
export function adfToText(node: unknown, opts: { max?: number; skipMentionId?: string } = {}): string {
  const max = opts.max ?? 8000
  const out: string[] = []
  let size = 0
  const walk = (n: unknown): void => {
    if (size >= max || !n || typeof n !== 'object') return
    const { type, text, content, attrs } = n as AdfNode
    if (type === 'text' && typeof text === 'string') {
      out.push(text)
      size += text.length
    } else if (type === 'hardBreak') {
      out.push('\n')
    } else if (type === 'mention' && attrs?.id !== opts.skipMentionId && typeof attrs?.text === 'string') {
      out.push(attrs.text)
    }
    if (Array.isArray(content)) content.forEach(walk)
    if (BLOCKS.has(type)) out.push('\n')
  }
  walk(node)
  return out.join('').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}
