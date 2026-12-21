import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GadgetConfig } from './GadgetConfig.js'
import { fakeForge } from '../test/fakeForge.js'

describe('GadgetConfig', () => {
  it('submits the trimmed JQL and agent', async () => {
    const forge = fakeForge()
    render(<GadgetConfig forge={forge} initial={{ jql: 'project = SAM1' }} />)
    const [, agent] = screen.getAllByRole('textbox')
    await userEvent.type(agent, ' DB.S.A ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(forge.submit).toHaveBeenCalledWith({ jql: 'project = SAM1', agentFqn: 'DB.S.A' })
  })
  it('blocks a bad FQN and reports a failed save', async () => {
    const forge = fakeForge()
    forge.submit.mockRejectedValueOnce(new Error('no'))
    render(<GadgetConfig forge={forge} />)
    const [, agent] = screen.getAllByRole('textbox')
    await userEvent.type(agent, 'bad')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.clear(agent)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText("Couldn't save the gadget. Try again in a moment.")
    expect(forge.submit).toHaveBeenCalledWith({ jql: '' })
  })
})
