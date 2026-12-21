import { configureDialogPayload } from './adminCeiling.js'
import { initTableauDashboardContext, sanitizeContextConfig, setContextConfig, type ContextConfig } from './context.js'

/** Tableau requires this key when the TREX includes `<configure-context-menu-item />`. */
export const CONFIGURE_MENU_ID = 'configure'

export const CONFIGURE_DIALOG_OPTIONS = { height: 560, width: 640 } as const

export function applySavedContextSettings(
  t: { extensions?: { settings?: { get?: (k: string) => string | undefined } } } | undefined,
  apply: (next: ContextConfig) => void = setContextConfig,
): void {
  const raw = t?.extensions?.settings?.get?.('agents-embed-context')
  if (!raw) return
  try {
    apply(sanitizeContextConfig(JSON.parse(raw)))
  } catch {
    /* ignore corrupt settings */
  }
}

export function configureDialogUrl(baseHref: string = typeof window !== 'undefined' ? window.location.href : ''): string {
  return new URL('config.html', baseHref).toString()
}

function isDialogClosedByUser(err: unknown): boolean {
  const rec = err as { errorCode?: string; message?: string } | null
  const code = String(rec?.errorCode ?? rec?.message ?? err ?? '')
  return /dialog.?closed.?by.?user/i.test(code)
}

/**
 * Context-menu callbacks passed to `tableau.extensions.initializeAsync`.
 * Keys must match the TREX `<context-menu>` entries exactly (error 3CA1D6A0).
 * Tableau requires this function to return the displayDialogAsync promise.
 */
export function contextMenuCallbacks(t: any): Record<string, () => void | Promise<unknown>> {
  return {
    [CONFIGURE_MENU_ID]() {
      const host = (globalThis as any).tableau ?? t
      const ui = host?.extensions?.ui
      if (!ui?.displayDialogAsync) {
        console.error('Tableau Configure is unavailable (displayDialogAsync missing)')
        return Promise.resolve()
      }
      return ui
        .displayDialogAsync(configureDialogUrl(), configureDialogPayload(), CONFIGURE_DIALOG_OPTIONS)
        .then(() => {
          applySavedContextSettings(host)
          return initTableauDashboardContext()
        })
        .catch((err: unknown) => {
          if (isDialogClosedByUser(err)) return
          console.error('Tableau Configure dialog failed', err)
        })
    },
  }
}
