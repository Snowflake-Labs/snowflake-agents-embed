import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { tableauHostAdapter } from './host/hostAdapter.js'
import { tableauShellAdapter } from './host/shellAdapter.js'
import { initTableauDashboardContext } from './tableau/context.js'
import { loadAdminCeilingBeforeRender } from './tableau/adminCeiling.js'
import { applySavedContextSettings, contextMenuCallbacks } from './tableau/contextMenu.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

async function waitForTableau(): Promise<any> {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const t = (globalThis as any).tableau
    // ui.displayDialogAsync only exists after initializeAsync — do not wait for it here.
    if (typeof t?.extensions?.initializeAsync === 'function') return t
    await new Promise((r) => setTimeout(r, 50))
  }
  return (globalThis as any).tableau
}

// Each step degrades rather than blocks: outside Tableau (harness, direct load) the chat still
// renders, just without dashboard context or saved settings.
async function init(): Promise<void> {
  const t = await waitForTableau()
  try {
    if (t?.extensions?.initializeAsync) {
      await t.extensions.initializeAsync(contextMenuCallbacks(t))
    }
    applySavedContextSettings(t)
  } catch (err) {
    console.error('Tableau initializeAsync failed', err)
  }
  try {
    await initTableauDashboardContext()
  } catch (err) {
    console.error('Tableau context init failed', err)
  }
  await loadAdminCeilingBeforeRender()
}

void bootHost({
  adapter: tableauHostAdapter,
  shell: tableauShellAdapter,
  init,
  logTag: '[tableau]',
  errorCopy: 'The Snowflake agent extension failed to start. Reload the dashboard and try again.',
})
