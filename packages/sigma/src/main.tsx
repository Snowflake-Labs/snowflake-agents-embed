import { client } from '@sigmacomputing/plugin'
import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { adapter } from './host/hostAdapter.js'
import { sigmaShellAdapter } from './host/shellAdapter.js'
import { loadAdminCeilingBeforeRender } from './sigma/adminCeiling.js'
import { configurePanel } from './sigma/panel.js'
import { startBridge } from './sigma/state.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

// Outside Sigma (dev server, direct load) the SDK handshake never answers; the chat still renders,
// just without workbook context.
async function init(): Promise<void> {
  try {
    startBridge(client)
    configurePanel(client)
  } catch (err) {
    console.error('Sigma plugin init failed', err)
  }
  await loadAdminCeilingBeforeRender()
}

void bootHost({
  adapter,
  shell: sigmaShellAdapter,
  init,
  logTag: '[sigma]',
  errorCopy: 'The Snowflake agent plugin failed to start. Reload the workbook and try again.',
})
