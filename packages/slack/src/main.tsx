import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { slackHostAdapter } from './host/hostAdapter.js'
import { slackShellAdapter } from './host/shellAdapter.js'
import { currentDeepLink } from './auth/session.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

async function init() {
  const link = currentDeepLink()
  return { initialAgentFqn: link.agentFqn, openThreadId: link.threadId }
}

void bootHost({
  adapter: slackHostAdapter,
  shell: slackShellAdapter,
  init,
  logTag: '[slack]',
  errorCopy: 'The Snowflake agent chat failed to start. Reload the page and try again.',
})
