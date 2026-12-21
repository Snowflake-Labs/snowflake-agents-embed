import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { getBridge, type BridgeInit } from './host/bridge.js'
import { servicenowHostAdapter } from './host/hostAdapter.js'
import { servicenowShellAdapter } from './host/shellAdapter.js'
import { loadEdgeInfo } from './host/state.js'
import { applyInit } from './servicenow/context.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

// The edge reports the auth mode; the component reports the record context. Outside ServiceNow
// (harness, direct load) the chat still renders, without record context.
async function init(): Promise<void> {
  const bridge = getBridge()
  const [info, ctx] = await Promise.allSettled([
    loadEdgeInfo(),
    bridge.connected ? bridge.request<BridgeInit>({ type: 'init' }) : Promise.resolve(null),
  ])
  if (info.status === 'rejected') console.error('[servicenow] session info failed', info.reason)
  if (ctx.status === 'fulfilled' && ctx.value) applyInit(ctx.value)
  else if (ctx.status === 'rejected') console.error('[servicenow] init failed', ctx.reason)
}

void bootHost({
  adapter: servicenowHostAdapter,
  shell: servicenowShellAdapter,
  init,
  logTag: '[servicenow]',
  errorCopy: 'The Snowflake agent failed to start. Reload the page and try again.',
})
