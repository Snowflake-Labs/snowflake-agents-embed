import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { getBridge, type BridgeInit } from './host/bridge.js'
import { salesforceHostAdapter } from './host/hostAdapter.js'
import { salesforceShellAdapter } from './host/shellAdapter.js'
import { applyInit } from './salesforce/context.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

// Degrades outside Salesforce (harness, direct load): the chat renders without record context.
async function init(): Promise<void> {
  const bridge = getBridge()
  if (!bridge.connected) return
  try {
    applyInit(await bridge.request<BridgeInit>({ type: 'init' }))
  } catch (err) {
    console.error('[salesforce] init failed', err)
  }
}

void bootHost({
  adapter: salesforceHostAdapter,
  shell: salesforceShellAdapter,
  init,
  logTag: '[salesforce]',
  errorCopy: 'The Snowflake agent failed to start. Reload the page and try again.',
})
