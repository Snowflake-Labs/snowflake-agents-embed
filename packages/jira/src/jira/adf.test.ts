import { describe, expect, it } from 'vitest'
import { adfToText, textToAdf } from './adf.js'

describe('textToAdf', () => {
  it('splits paragraphs on blank lines and keeps line breaks', () => {
    expect(textToAdf('one\ntwo\n\n\nthree')).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'three' }] },
      ],
    })
  })
})

describe('adfToText', () => {
  it('flattens blocks, breaks and mentions, and caps the length', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Hi ' }, { type: 'mention', attrs: { text: '@Ada' } }, { type: 'hardBreak' }, { type: 'text', text: 'next' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }] }] },
      ],
    }
    expect(adfToText(doc)).toBe('Hi @Ada\nnext\nitem')
    expect(adfToText(doc, 3)).toBe('Hi')
    expect(adfToText(null)).toBe('')
  })
})
