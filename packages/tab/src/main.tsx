// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import * as microsoftTeams from '@microsoft/teams-js'
import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import type { HostBootResult } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { tabHostAdapter } from './host/hostAdapter.js'
import { tabShellAdapter } from './host/shellAdapter.js'
import { TabConfig } from './components/TabConfig.js'
import { LinkScreen } from './components/LinkScreen.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

const BOOTSTRAP_ERROR_COPY = 'Could not connect to Microsoft Teams — reload'

async function init(): Promise<HostBootResult> {
  await microsoftTeams.app.initialize()
  const ctx = await microsoftTeams.app.getContext()

  document.documentElement.setAttribute('data-agents-theme', ctx.app?.theme ?? 'default')

  if (window.location.pathname.endsWith('/config')) return { element: <TabConfig /> }

  // Deep-link: subEntityId = "signin:<code>" — finish linking a bot chat user.
  const subEntityId = ctx.page?.subPageId
  const signinCode = subEntityId?.startsWith('signin:') ? subEntityId.slice('signin:'.length) : ''
  if (signinCode) return { element: <LinkScreen code={signinCode} /> }

  // Deep-link: subEntityId = "thread:<id>" — open that thread on load.
  let openThreadId: number | undefined
  if (subEntityId?.startsWith('thread:')) {
    const id = parseInt(subEntityId.slice('thread:'.length), 10)
    if (!isNaN(id)) openThreadId = id
  }
  // Read agentFqn from the tab content URL (set by TabConfig via pages.config.setConfig).
  const initialAgentFqn = new URLSearchParams(window.location.search).get('agentFqn') ?? undefined
  return { initialAgentFqn, openThreadId }
}

void bootHost({
  adapter: tabHostAdapter,
  shell: tabShellAdapter,
  init,
  logTag: '[tab]',
  errorCopy: BOOTSTRAP_ERROR_COPY,
  // Tells Teams the tab has finished loading. Without this the client can leave the
  // iframe's layout/sizing in a provisional state, which is what breaks the
  // height:100% cascade the message list relies on to become scrollable.
  afterRender: () => {
    microsoftTeams.app.notifyAppLoaded()
    void microsoftTeams.app.notifySuccess()
  },
  // The SDK may not be initialized if bootstrap itself failed; bootHost swallows that throw.
  onBootError: () => microsoftTeams.app.notifyAppLoaded(),
})
