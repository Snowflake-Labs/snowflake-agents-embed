import { useSyncExternalStore } from 'react'
import { EMPTY_MODEL, type DataModel } from './dataModel.js'
import { DEFAULT_SETTINGS, type VisualSettings } from './settings.js'

/** The slice of IVisualHost the visual uses; typed loosely so tests can fake it. */
export interface VisualHostLike {
  locale?: string
  colorPalette?: { isHighContrast?: boolean; foreground?: { value: string }; background?: { value: string } }
  launchUrl?(url: string): void
  applyJsonFilter?(filter: unknown, objectName: string, propertyName: string, action: number): void
  createSelectionManager?(): SelectionManagerLike
  createSelectionIdBuilder?(): any
  acquireAADTokenService?: {
    acquireAADTokenstatus(): Promise<number>
    acquireAADToken(): Promise<{ accessToken?: string } | string>
  }
  persistProperties?(changes: unknown): void
  tooltipService?: TooltipServiceLike
  fetchMoreData?(aggregateSegments?: boolean): boolean
}

export interface TooltipServiceLike {
  show(options: unknown): void
  hide(options: unknown): void
}

export interface ViewInfo {
  viewMode?: number
  viewport?: { width: number; height: number }
  isMobile?: boolean
}

export interface SelectionManagerLike {
  select(ids: unknown | unknown[], multi?: boolean): Promise<unknown>
  clear(): Promise<unknown>
  getSelectionIds(): unknown[]
  showContextMenu?(item: unknown, point: { x: number; y: number }): void
  registerOnSelectCallback?(cb: (ids: unknown[]) => void): void
}

export interface VisualState {
  host: VisualHostLike | null
  selectionManager: SelectionManagerLike | null
  model: DataModel
  /** Raw `dataView.table`, needed to build per-row selection ids. */
  table: unknown
  jsonFilters: any[]
  selectionCount: number
  settings: VisualSettings
  isHighContrast: boolean
  foreground?: string
  background?: string
  locale: string
  view: ViewInfo
  /** Thread id saved by a bookmark/report state, read once on first update. */
  restoreThreadId?: number
  updateSeq: number
}

const INITIAL: VisualState = {
  host: null,
  selectionManager: null,
  model: EMPTY_MODEL,
  table: undefined,
  jsonFilters: [],
  selectionCount: 0,
  settings: DEFAULT_SETTINGS,
  isHighContrast: false,
  locale: 'en-US',
  view: {},
  updateSeq: 0,
}

let state: VisualState = INITIAL
const listeners = new Set<() => void>()

export function getVisualState(): VisualState {
  return state
}

export function patchVisualState(patch: Partial<VisualState>): void {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export function resetVisualState(): void {
  state = INITIAL
  listeners.forEach((l) => l())
}

export function subscribeVisualState(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export function useVisualState<T>(select: (s: VisualState) => T): T {
  return useSyncExternalStore(subscribeVisualState, () => select(state))
}

/** Resolves true when the next `update()` lands, false after `ms`. */
export function waitForUpdate(ms = 1500): Promise<boolean> {
  const seq = state.updateSeq
  return new Promise((resolve) => {
    let done = false
    const finish = (v: boolean) => { if (!done) { done = true; unsub(); clearTimeout(timer); resolve(v) } }
    const unsub = subscribeVisualState(() => { if (state.updateSeq !== seq) finish(true) })
    const timer = setTimeout(() => finish(false), ms)
  })
}
