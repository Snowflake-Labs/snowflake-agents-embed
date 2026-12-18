import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, setCachedCeiling } from './adminCeiling.js'
import { getContextConfig, resetTableauDashboardContext } from './context.js'
import {
  applySavedContextSettings,
  CONFIGURE_DIALOG_OPTIONS,
  CONFIGURE_MENU_ID,
  configureDialogUrl,
  contextMenuCallbacks,
} from './contextMenu.js'

describe('contextMenuCallbacks', () => {
  it('registers exactly the configure item the TREX declares', () => {
    expect(Object.keys(contextMenuCallbacks({}))).toEqual([CONFIGURE_MENU_ID])
  })

  it('opens config.html on the same origin and reapplies settings on save', async () => {
    resetTableauDashboardContext()
    setCachedCeiling({ ...DEFAULT_CEILING })
    const displayDialogAsync = vi.fn().mockResolvedValue('saved')
    const t = {
      extensions: {
        ui: { displayDialogAsync },
        settings: { get: () => JSON.stringify({ includeSelections: true }) },
      },
    }
    contextMenuCallbacks(t)[CONFIGURE_MENU_ID]()
    expect(displayDialogAsync).toHaveBeenCalledWith(
      configureDialogUrl(),
      ' ',
      CONFIGURE_DIALOG_OPTIONS,
    )
    await vi.waitFor(() => {
      expect(getContextConfig().includeSelections).toBe(true)
    })
    resetTableauDashboardContext()
  })
})

describe('configureDialogUrl', () => {
  it('resolves config.html next to the extension page', () => {
    expect(configureDialogUrl('https://agents.example/index.html')).toBe('https://agents.example/config.html')
  })
})

describe('applySavedContextSettings', () => {
  it('ignores missing and corrupt settings', () => {
    const apply = vi.fn()
    applySavedContextSettings(undefined, apply)
    applySavedContextSettings({ extensions: { settings: { get: () => undefined } } }, apply)
    applySavedContextSettings({ extensions: { settings: { get: () => '{not-json' } } }, apply)
    expect(apply).not.toHaveBeenCalled()
  })
})
