import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { getBridge, type BridgeInit } from './host/bridge.js'
import { sapHostAdapter } from './host/hostAdapter.js'
import { sapShellAdapter } from './host/shellAdapter.js'
import { loadEdgeInfo } from './host/state.js'
import { applyInit } from './sap/context.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

// The edge reports the auth mode; the SAP-side bridge reports the object in front of the user and pushes
// `contextChanged` when they move to another app or object. Outside SAP (harness, direct load) the chat
// still renders, without context.
async function init(): Promise<void> {
  const bridge = getBridge()
  const [info, ctx] = await Promise.allSettled([
    loadEdgeInfo(),
    bridge.connected ? bridge.request<BridgeInit>({ type: 'init' }) : Promise.resolve(null),
  ])
  if (info.status === 'rejected') console.error('[sap] session info failed', info.reason)
  if (ctx.status === 'fulfilled' && ctx.value) applyInit(ctx.value)
  else if (ctx.status === 'rejected') console.error('[sap] init failed', ctx.reason)
  bridge.onContextChanged(applyInit)
}

void bootHost({
  adapter: sapHostAdapter,
  shell: sapShellAdapter,
  init,
  logTag: '[sap]',
  errorCopy: 'The Snowflake agent failed to start. Reload the page and try again.',
})
