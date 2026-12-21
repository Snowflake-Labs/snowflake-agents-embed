import { bootHost, type HostBootResult } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { getForge } from './host/forge.js'
import { jiraHostAdapter } from './host/hostAdapter.js'
import { jiraShellAdapter } from './host/shellAdapter.js'
import { loadContext } from './jira/context.js'
import { GadgetConfig } from './jira/GadgetConfig.js'
import { SettingsPage } from './jira/SettingsPage.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

// Degrades outside Jira (harness, direct load): the chat renders without issue context.
async function init(): Promise<HostBootResult | void> {
  try {
    const forge = await getForge()
    await forge.enableTheme().catch(() => {})
    const ctx = await forge.getContext()
    if (ctx.extension?.type === 'jira:projectSettingsPage') {
      return { element: <SettingsPage forge={forge} projectKey={ctx.extension.project?.key} /> }
    }
    if (ctx.extension?.type === 'jira:dashboardGadget' && ctx.extension.entryPoint === 'edit') {
      return { element: <GadgetConfig forge={forge} initial={ctx.extension.gadgetConfiguration} /> }
    }
    // Forge sizes the iframe to the document; a chat that fills 100% of it would collapse to its header.
    document.documentElement.classList.add(ctx.extension?.type === 'jira:dashboardGadget' ? 'jira-chat-gadget' : 'jira-chat')
    await loadContext(forge, ctx)
  } catch (err) {
    console.error('[jira] init failed', err)
  }
}

void bootHost({
  adapter: jiraHostAdapter,
  shell: jiraShellAdapter,
  init,
  logTag: '[jira]',
  errorCopy: 'The Snowflake agent failed to start. Reload the page and try again.',
})
