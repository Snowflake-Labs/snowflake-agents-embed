import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, act } from '@testing-library/react'
import { startDraftThread } from '@snowflake-agents-embed/chat-core/host/mountHost'
import { patchVisualState } from './visualState.js'
import { AskSelectionChip, askDraft } from './AskSelectionChip.js'

vi.mock('@snowflake-agents-embed/chat-core/host/mountHost', () => ({ startDraftThread: vi.fn() }))

describe('AskSelectionChip', () => {
  it('renders only with a selection and prefills a new thread', () => {
    const { container } = render(<AskSelectionChip />)
    expect(container.firstChild).toBeNull()
    act(() => patchVisualState({ selectionCount: 2 }))
    fireEvent.click(screen.getByText('Ask about this selection'))
    expect(startDraftThread).toHaveBeenCalledWith(askDraft(2))
  })

  it('pluralises', () => {
    expect(askDraft(1)).toContain('1 mark I')
  })
})
