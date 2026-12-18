// Atlassian Document Format, just enough for the SPA: plain text to ADF (comments, descriptions the
// agent writes) and ADF to plain text (issue descriptions sent as context).

export interface AdfNode {
  type: string
  text?: string
  content?: AdfNode[]
  attrs?: Record<string, unknown>
}

export function textToAdf(text: string): AdfNode {
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: p.split('\n').flatMap((line, i) => (i ? [{ type: 'hardBreak' }, { type: 'text', text: line }] : [{ type: 'text', text: line }])),
    })),
  } as AdfNode
}

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'panel', 'rule'])

export function adfToText(node: unknown, max = 4000): string {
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
    } else if (type === 'mention' && typeof attrs?.text === 'string') {
      out.push(attrs.text)
    }
    if (Array.isArray(content)) content.forEach(walk)
    if (BLOCKS.has(type)) out.push('\n')
  }
  walk(node)
  return out.join('').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}
