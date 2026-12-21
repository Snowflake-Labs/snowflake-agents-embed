import { describe, expect, it } from 'vitest'
import { extractWritebackFences, MAX_WRITEBACK_FENCES, parseWritebackFence } from './fence.js'

const KINDS = ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'] as const
const reg = { fenceLanguage: 'tableau-action', kinds: KINDS }
const ceiling = { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: [...KINDS] }
const parse = (raw: string, c = ceiling, author: readonly string[] = KINDS) => parseWritebackFence(raw, reg, c, author)

describe('parseWritebackFence', () => {
  it('rejects invalid JSON and unknown actions', () => {
    expect(parse('nope').ok).toBe(false)
    expect(parse(JSON.stringify({ action: 'dropTable' })).ok).toBe(false)
    expect(parse('null').ok).toBe(false)
    expect(parse('[]').ok).toBe(false)
  })

  it('clamps to the admin ceiling and author toggles', () => {
    const fence = JSON.stringify({ action: 'applyFilter', field: 'Region', values: ['West'] })
    expect(parse(fence, { ...ceiling, allowWriteback: false }).ok).toBe(false)
    expect(parse(fence, { ...ceiling, writebackKinds: ['selectMarks'] }).ok).toBe(false)
    expect(parse(fence, ceiling, ['selectMarks']).ok).toBe(false)
    expect(parse(fence)).toMatchObject({ ok: true, action: { action: 'applyFilter', field: 'Region' } })
  })

  it('lets the host normalize fields and reject them', () => {
    const r = {
      ...reg,
      normalize: (rec: Record<string, unknown>, kind: string) =>
        rec.field ? { action: kind, field: String(rec.field) } : 'field required',
    }
    expect(parseWritebackFence(JSON.stringify({ action: 'clearFilter' }), r, ceiling, KINDS)).toEqual({ ok: false, error: 'field required' })
    expect(parseWritebackFence(JSON.stringify({ action: 'clearFilter', field: 'R', junk: 1 }), r, ceiling, KINDS))
      .toEqual({ ok: true, action: { action: 'clearFilter', field: 'R' } })
  })
})

describe('extractWritebackFences', () => {
  it('returns each body in order and strips the blocks', () => {
    const md = 'Done.\n\n```slack-action\n{"action":"postMessage","text":"a"}\n```\n\nThen:\n~~~ slack-action\n{"action":"openUrl"}\n~~~'
    expect(extractWritebackFences(md, 'slack-action')).toEqual({
      bodies: ['{"action":"postMessage","text":"a"}', '{"action":"openUrl"}'],
      text: 'Done.\n\nThen:',
    })
  })

  it('leaves other languages, unclosed blocks and inline mentions alone', () => {
    const md = '```sql\nselect 1\n```\nuse `slack-action` like this\n```slack-action\n{"open":1}'
    expect(extractWritebackFences(md, 'slack-action')).toEqual({ bodies: [], text: md })
  })

  it('caps the number of actions but still strips every block', () => {
    const block = '```slack-action\n{}\n```'
    const out = extractWritebackFences(Array(MAX_WRITEBACK_FENCES + 2).fill(block).join('\n'), 'slack-action')
    expect(out.bodies).toHaveLength(MAX_WRITEBACK_FENCES)
    expect(out.text).toBe('')
  })
})
