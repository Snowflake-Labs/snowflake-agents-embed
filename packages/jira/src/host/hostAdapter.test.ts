import { describe, expect, it } from 'vitest'
import { isValidElement, type ReactElement } from 'react'
import { jiraHostAdapter } from './hostAdapter.js'

describe('jiraHostAdapter.renderMessageExtension', () => {
  it('passes streaming and autoApplyScope through to the chip, so navigation can auto-run in a live answer', () => {
    const el = jiraHostAdapter.renderMessageExtension!({
      language: 'jira-action',
      text: '{"action":"openIssue","issueKey":"SAM1-7"}',
      streaming: true,
      autoApplyScope: 'turn-1',
    })
    expect(isValidElement(el)).toBe(true)
    const props = (el as ReactElement<{ streaming?: boolean; autoApplyScope?: string }>).props
    expect(props.streaming).toBe(true)
    expect(props.autoApplyScope).toBe('turn-1')
  })

  it('renders nothing for another fence language', () => {
    expect(jiraHostAdapter.renderMessageExtension!({ language: 'sap-action', text: '{}' })).toBeNull()
  })
})
