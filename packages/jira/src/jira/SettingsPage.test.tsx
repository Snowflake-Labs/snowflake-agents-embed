import { describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsPage } from './SettingsPage.js'
import { fakeForge, ok, type JiraRoute } from '../test/fakeForge.js'

const PROP = '/rest/api/3/project/SAM1/properties/snowflake-agents-embed.settings'

function setup(routes: Record<string, JiraRoute>) {
  const forge = fakeForge({ routes })
  render(<SettingsPage forge={forge} projectKey="SAM1" />)
  return forge
}

describe('SettingsPage', () => {
  it('loads saved settings and saves only project kinds when write-back is on', async () => {
    let saved: unknown
    setup({
      [`GET ${PROP}`]: ok({ value: { allowWriteback: true, writebackKinds: ['addComment'] } }),
      [`PUT ${PROP}`]: ({ body }) => {
        saved = body
        return new Response(null, { status: 200 })
      },
    })
    const comment = await screen.findByLabelText('Add comments to the current issue')
    await waitFor(() => expect((comment as HTMLInputElement).checked).toBe(true))
    await userEvent.click(screen.getByLabelText('Move the current issue through the workflow'))
    await userEvent.type(screen.getByRole('textbox'), 'DB.S.AGENT')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Saved.')
    expect(saved).toEqual({ allowWriteback: true, writebackKinds: ['addComment', 'transitionIssue'], agentFqn: 'DB.S.AGENT' })
  })

  it('starts default-deny with nothing saved, drops kinds when write-back is off, and blocks a bad FQN', async () => {
    let saved: unknown
    setup({
      [`GET ${PROP}`]: () => new Response(null, { status: 404 }),
      [`PUT ${PROP}`]: ({ body }) => {
        saved = body
        return new Response(null, { status: 200 })
      },
    })
    const toggle = await screen.findByLabelText('Let the agent change Jira in this project')
    await waitFor(() => expect((toggle as HTMLInputElement).disabled).toBe(false))
    expect((toggle as HTMLInputElement).checked).toBe(false)
    await userEvent.type(screen.getByRole('textbox'), 'not-an-fqn')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.clear(screen.getByRole('textbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Saved.')
    expect(saved).toEqual({ allowWriteback: false, writebackKinds: [] })
  })

  it('explains a 403 from a non-admin', async () => {
    setup({ [`GET ${PROP}`]: () => new Response(null, { status: 404 }), [`PUT ${PROP}`]: () => new Response(null, { status: 403 }) })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Only project admins can change these settings.')
  })

  it('needs a project', () => {
    render(<SettingsPage forge={fakeForge()} />)
    expect(screen.getByText("Open this page from a project's settings.")).toBeTruthy()
  })
})
