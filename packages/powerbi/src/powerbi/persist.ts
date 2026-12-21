import { getVisualState } from './visualState.js'

/** Save the active thread id into the report (restored by bookmarks and reloads). */
export function persistThreadId(threadId: number): void {
  const st = getVisualState()
  if (st.settings.savedThreadId === threadId) return
  st.host?.persistProperties?.({ merge: [{ objectName: 'state', selector: null, properties: { threadId } }] })
}
