import { describe, expect, it } from 'vitest'
import { adfToText, inline, markdownToAdf, MAX_MARKDOWN_CHARS } from './adf.js'

describe('inline', () => {
  it('marks bold, italic, strike, code and https links only', () => {
    expect(inline('a **b** _c_ ~~d~~ `e` [f](https://x.example/p) [g](javascript:alert(1))')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'text', text: 'b', marks: [{ type: 'strong' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'c', marks: [{ type: 'em' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'd', marks: [{ type: 'strike' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'e', marks: [{ type: 'code' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'f', marks: [{ type: 'link', attrs: { href: 'https://x.example/p' } }] },
      { type: 'text', text: ' [g](javascript:alert(1))' },
    ])
  })
})

describe('markdownToAdf', () => {
  it('converts the blocks agents write', () => {
    const md = ['# Title', '', 'Para one', 'continues.', '', '- a', '- b', '', '1. x', '2. y', '', '> quoted', '', '```sql', 'select 1', '```', '', '---', '', '| A | B |', '|---|---|', '| 1 | 2 |'].join('\n')
    const types = markdownToAdf(md).content.map((n) => n.type)
    expect(types).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'rule', 'table'])
    const doc = markdownToAdf(md)
    expect(doc.content[1]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'Para one continues.' }] })
    expect(doc.content[5]).toEqual({ type: 'codeBlock', attrs: { language: 'sql' }, content: [{ type: 'text', text: 'select 1' }] })
    const table = doc.content[7]
    expect(table.content?.map((r) => r.content?.map((c) => c.type))).toEqual([['tableHeader', 'tableHeader'], ['tableCell', 'tableCell']])
  })
  it('caps the input and handles an empty code fence', () => {
    expect(markdownToAdf('x'.repeat(MAX_MARKDOWN_CHARS + 10)).content[0].content?.[0].text?.length).toBe(MAX_MARKDOWN_CHARS)
    expect(markdownToAdf('```\n```').content[0]).toEqual({ type: 'codeBlock', content: [] })
  })
})

describe('adfToText', () => {
  it('drops mentions of the app and keeps others', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'app', text: '@Snowflake Agent' } }, { type: 'text', text: ' hi ' }, { type: 'mention', attrs: { id: 'u2', text: '@Bob' } }] }] }
    expect(adfToText(doc, { skipMentionId: 'app' })).toBe('hi @Bob')
    expect(adfToText({ content: [{ type: 'text', text: 'abcdef' }] }, { max: 3 })).toBe('abc')
  })
})
