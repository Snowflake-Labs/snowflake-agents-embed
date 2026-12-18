import { describe, expect, it } from 'vitest'
import { applyWriteback, effectiveBotKinds, normalizeBotAction, writebackPreamble } from './writeback.js'
import { baseConfig } from '../test/config.js'
import { fakeJira, ISSUE } from '../test/fakeJira.js'
import { MemoryKv } from '../state/memory.js'
import { createStateStore } from '../state/store.js'

const on = baseConfig({
  adminCeiling: { allowIssueContext: true, allowWriteback: true, writebackKinds: ['addComment', 'updateFields', 'transitionIssue', 'createIssue', 'linkIssues'] },
  botWritebackKinds: ['addComment', 'updateFields', 'transitionIssue'],
})
const all = { allowWriteback: true, writebackKinds: ['addComment', 'updateFields', 'transitionIssue', 'createIssue'] }
const fence = (o: unknown) => `Done.\n\n\`\`\`jira-action\n${JSON.stringify(o)}\n\`\`\`\n`

function ctx(granted: string[]) {
  const jira = fakeJira({ granted })
  return { jira, c: { config: on, jira, state: createStateStore(new MemoryKv()), issue: ISSUE, accountId: 'u1', answerKey: 'i:1' } }
}

describe('effectiveBotKinds', () => {
  it('intersects ceiling, bot kinds and project kinds; any off is none', () => {
    expect(effectiveBotKinds(on, all)).toEqual(['addComment', 'updateFields', 'transitionIssue'])
    expect(effectiveBotKinds(on, { ...all, allowWriteback: false })).toEqual([])
    expect(effectiveBotKinds(baseConfig({ botWritebackKinds: ['addComment'] }), all)).toEqual([])
    expect(writebackPreamble([])).toBeUndefined()
    expect(writebackPreamble(['addComment'])).toContain('language jira-action')
  })
})

describe('normalizeBotAction', () => {
  it('pins actions to the asking issue and validates fields', () => {
    expect(normalizeBotAction({ body: ' hi ', issueKey: 'X-1' }, 'addComment', ISSUE)).toEqual({ action: 'addComment', issueKey: 'SAM1-7', body: 'hi' })
    expect(normalizeBotAction({ fields: { priority: 'High', assignee: null } }, 'updateFields', ISSUE)).toEqual({
      action: 'updateFields', issueKey: 'SAM1-7', fields: { priority: { name: 'High' }, assignee: null },
    })
    expect(normalizeBotAction({ fields: { customfield_1: 'x' } }, 'updateFields', ISSUE)).toContain("can't be changed")
    expect(normalizeBotAction({ issueKey: 'SAM1-7' }, 'linkIssues', ISSUE)).toBe('An issue cannot be linked to itself.')
    expect(normalizeBotAction({ summary: 'S' }, 'createIssue', { ...ISSUE, projectKey: undefined })).toBe('There is no current project.')
    expect(normalizeBotAction({}, 'openIssue', ISSUE)).toBe('Unsupported action "openIssue".')
  })
})

describe('applyWriteback', () => {
  it("runs an allowed action once, only with the commenter's own permission", async () => {
    const { jira, c } = ctx(['TRANSITION_ISSUES'])
    const r = await applyWriteback(c, fence({ action: 'transitionIssue', to: 'done' }), ['transitionIssue'])
    expect(r.text).toBe('Done.')
    expect(r.results).toEqual([{ kind: 'transitionIssue', ok: true, message: 'Moved SAM1-7 to Done.' }])
    expect(jira.transition).toHaveBeenCalledWith('SAM1-7', '31')
    expect((await applyWriteback(c, fence({ action: 'transitionIssue', to: 'done' }), ['transitionIssue'])).results[0].message).toBe('Already applied.')
  })

  it('refuses without the Jira permission, outside the kinds, and with write-back off', async () => {
    const { jira, c } = ctx(['EDIT_ISSUES'])
    expect((await applyWriteback(c, fence({ action: 'updateFields', fields: { assignee: 'u2' } }), ['updateFields'])).results[0].message).toContain('ASSIGN_ISSUES')
    expect((await applyWriteback(c, fence({ action: 'addComment', body: 'x' }), ['updateFields'])).results[0].message).toBe('Action "addComment" is not allowed.')
    expect((await applyWriteback(c, fence({ action: 'addComment', body: 'x' }), [])).results[0].message).toBe('Write-back is not turned on for this project.')
    expect(jira.updateFields).not.toHaveBeenCalled()
    expect(jira.addComment).not.toHaveBeenCalled()
  })

  it('reports a Jira refusal and leaves text without fences untouched', async () => {
    const { jira, c } = ctx(['ADD_COMMENTS'])
    jira.addComment.mockRejectedValueOnce(Object.assign(new Error('x'), { detail: 'too long' }))
    expect((await applyWriteback(c, fence({ action: 'addComment', body: 'x' }), ['addComment'])).results[0]).toEqual({ kind: 'addComment', ok: false, message: 'Jira refused it: too long' })
    expect(await applyWriteback(c, 'plain', ['addComment'])).toEqual({ text: 'plain', results: [] })
  })
})

describe('normalizeBotAction edge cases', () => {
  it.each<[Record<string, unknown>, string, string]>([
    [{ body: '' }, 'addComment', 'body must be'],
    [{ fields: 'x' }, 'updateFields', 'fields must be an object.'],
    [{ fields: {} }, 'updateFields', 'fields is empty.'],
    [{ issueType: '<b>', summary: 'S' }, 'createIssue', 'issueType'],
    [{ summary: '' }, 'createIssue', 'summary must be'],
    [{ summary: 'S', description: 'x'.repeat(10_001) }, 'createIssue', 'description is longer'],
    [{ summary: 'S', parentKey: 'bad' }, 'createIssue', 'parentKey'],
    [{ linkType: '<x>', issueKey: 'SAM1-8' }, 'linkIssues', 'linkType'],
    [{ issueKey: 'nope' }, 'linkIssues', 'issueKey must be'],
    [{ to: '' }, 'transitionIssue', 'to must be'],
  ])('%j as %s', (raw, kind, msg) => {
    expect(normalizeBotAction(raw, kind, ISSUE)).toContain(msg)
  })
})

describe('applyWriteback runs each kind', () => {
  it('creates, links, updates and reports an unknown transition', async () => {
    const { jira, c } = ctx(['CREATE_ISSUES', 'LINK_ISSUES', 'EDIT_ISSUES', 'TRANSITION_ISSUES'])
    const kinds = ['createIssue', 'linkIssues', 'updateFields', 'transitionIssue'] as const
    const cfg = { ...c, config: baseConfig({ adminCeiling: { allowIssueContext: true, allowWriteback: true, writebackKinds: [...kinds] } }) }
    const md = [
      fence({ action: 'createIssue', summary: 'S', description: '**d**', parentKey: 'SAM1-7' }),
      fence({ action: 'linkIssues', issueKey: 'SAM1-8' }),
      fence({ action: 'updateFields', fields: { labels: ['a'] } }),
      fence({ action: 'transitionIssue', to: 'Closed' }),
      fence({ action: 'nope' }),
    ].join('\n')
    const { results } = await applyWriteback(cfg, md, kinds)
    expect(results.map((r) => r.message)).toEqual([
      'Created SAM1-8.',
      'Linked SAM1-7 to SAM1-8 (Relates).',
      'Updated labels on SAM1-7.',
      'Not applied: SAM1-7 cannot move to "Closed". Available: Done.',
      'Unsupported jira-action.',
    ])
    expect(jira.createIssue).toHaveBeenCalledWith(expect.objectContaining({ parent: { key: 'SAM1-7' }, description: expect.objectContaining({ type: 'doc' }) }))
    expect(jira.permittedFor).toHaveBeenCalledTimes(1)
  })
  it('falls back to a generic message for an error without detail', async () => {
    const { jira, c } = ctx(['ADD_COMMENTS'])
    jira.addComment.mockRejectedValueOnce(new Error('boom'))
    expect((await applyWriteback(c, fence({ action: 'addComment', body: 'x' }), ['addComment'])).results[0].message).toBe('Jira refused the change.')
  })
})
