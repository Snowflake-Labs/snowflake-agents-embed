import React from 'react'
import { mountHost } from '@snowflake-agents-embed/chat-core/host/mountHost'
import { FormattingSettingsService } from 'powerbi-visuals-utils-formattingmodel'
import { powerBiHostAdapter } from './host/hostAdapter.js'
import { powerBiShellAdapter } from './host/shellAdapter.js'
import { AskSelectionChip } from './powerbi/AskSelectionChip.js'
import { buildDataModel } from './powerbi/dataModel.js'
import { toFormattingModel } from './powerbi/formattingSettings.js'
import { readSettings, effectiveSettings } from './powerbi/settings.js'
import { getVisualState, patchVisualState, resetVisualState } from './powerbi/visualState.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'

const UPDATE_TYPE_DATA = 2
const FILTER_KEY = 'jsonFilters'

export class Visual {
  private host: any
  private mounted: { unmount(): void } | null = null
  private element: HTMLElement
  private fmtService = new FormattingSettingsService()
  private lastDataView: any

  constructor(options: any) {
    this.host = options.host
    this.element = options.element as HTMLElement
    try {
      resetVisualState()
      const selectionManager = this.host.createSelectionManager()
      selectionManager.registerOnSelectCallback?.((ids: unknown[]) => patchVisualState({ selectionCount: ids.length }))
      patchVisualState({ host: this.host, selectionManager, locale: this.host.locale ?? 'en-US' })
      const el = this.element
      el.style.width = '100%'
      el.style.height = '100%'
      const mount = document.createElement('div')
      mount.id = 'root'
      mount.style.cssText = 'width:100%;height:100%'
      el.appendChild(mount)
      this.mounted = mountHost({
        adapter: powerBiHostAdapter,
        shell: powerBiShellAdapter,
        element: mount,
        extras: React.createElement(AskSelectionChip, { key: 'ask' }),
      })
    } catch (e) {
      this.showError('constructor', e)
    }
  }

  update(options: any): void {
    const events = this.host.eventService
    events?.renderingStarted(options)
    try {
      const dv = options.dataViews?.[0]
      this.lastDataView = dv
      const palette = this.host.colorPalette
      const model = buildDataModel(dv)
      const settings = readSettings(dv?.metadata?.objects)
      const first = getVisualState().updateSeq === 0
      patchVisualState({
        view: { viewMode: options.viewMode, viewport: options.viewport, isMobile: options.viewport ? options.viewport.width < 480 : false },
        ...(first ? { restoreThreadId: settings.savedThreadId } : {}),
        model,
        table: dv?.table,
        jsonFilters: options.jsonFilters ?? [],
        selectionCount: getVisualState().selectionManager?.getSelectionIds().length ?? 0,
        settings,
        isHighContrast: !!palette?.isHighContrast,
        foreground: palette?.foreground?.value,
        background: palette?.background?.value,
        locale: this.host.locale ?? 'en-US',
        updateSeq: getVisualState().updateSeq + 1,
      })
      if (options.type === UPDATE_TYPE_DATA || options.operationKind !== undefined) this.maybeFetchMore(model.hasMore, dv?.metadata?.segment)
      events?.renderingFinished(options)
    } catch (e) {
      this.showError('update', e)
      events?.renderingFailed(options, e instanceof Error ? e.message : String(e))
    }
  }

  // Power BI hides exceptions thrown by a custom visual, so log and show them in the frame.
  private showError(phase: string, e: unknown): void {
    console.error(`[powerbi visual] ${phase} failed:`, e)
    try {
      const panel = this.element.querySelector('[data-visual-error]') ?? this.element.appendChild(document.createElement('div'))
      panel.setAttribute('data-visual-error', phase)
      panel.setAttribute('role', 'alert')
      ;(panel as HTMLElement).style.cssText = 'padding:12px;font:12px sans-serif;color:#a4262c;white-space:pre-wrap'
      panel.textContent = `Snowflake Agent failed to ${phase === 'constructor' ? 'load' : 'update'}: ${e instanceof Error ? e.message : String(e)}`
    } catch {
      // Nothing more to do if even the panel cannot render.
    }
  }

  private maybeFetchMore(hasMore: boolean, segment: unknown): void {
    const s = effectiveSettings(getVisualState().settings)
    if (!s.includeSummaryData || !hasMore || !segment) return
    if (getVisualState().model.rows.length >= s.maxSummaryRows) return
    this.host.fetchMoreData?.()
  }

  getFormattingModel(): unknown {
    return toFormattingModel(this.fmtService, this.lastDataView, getVisualState().settings)
  }

  destroy(): void {
    this.mounted?.unmount()
    resetVisualState()
  }
}

export { FILTER_KEY }
