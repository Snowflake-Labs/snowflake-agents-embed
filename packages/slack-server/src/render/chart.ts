// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { sanitizeChartSpec, denyAllVegaLoader } from '@snowflake-agents-embed/chat-core/host/chartSpec'
import type { VegaLiteSpec } from '@snowflake-agents-embed/chat-core/types'
import { compile } from 'vega-lite'
import { parse, View, type Loader } from 'vega'
import { expressionInterpreter } from 'vega-interpreter'
import { Resvg } from '@resvg/resvg-js'

const MAX_WIDTH_PX = 1600
const DEFAULT_SIZE = { width: 640, height: 360 }
/** DejaVu is installed in the image (Dockerfile); Helvetica/Arial cover a macOS or Windows dev machine. */
export const CHART_FONT = 'DejaVu Sans, Helvetica, Arial, sans-serif'

export interface RenderedChart {
  png: Uint8Array
  title?: string
}

function chartTitle(spec: Record<string, unknown>): string | undefined {
  const t = spec.title
  if (typeof t === 'string') return t
  if (t && typeof t === 'object' && typeof (t as { text?: unknown }).text === 'string') return (t as { text: string }).text
  return undefined
}

/** The sanitized spec with the default size, a white background and the chart font (unless the spec sets one). */
export function chartSpec(safe: Record<string, unknown>): Record<string, unknown> {
  return {
    ...DEFAULT_SIZE,
    ...safe,
    background: 'white',
    config: { font: CHART_FONT, ...((safe.config as object | undefined) ?? {}) },
  }
}

/**
 * Agent Vega-Lite spec to PNG, entirely in-process: no network (deny-all loader, inline data
 * only), no eval (the AST interpreter, CSP-safe) and no DOM (renderer 'none' then toSVG).
 * Returns undefined when the spec does not survive sanitizing or fails to render.
 */
export async function renderChartPng(raw: VegaLiteSpec): Promise<RenderedChart | undefined> {
  const safe = sanitizeChartSpec(raw) as Record<string, unknown> | null | undefined
  if (!safe) return undefined
  try {
    const spec = chartSpec(safe)
    const vg = compile(spec as never).spec
    const view = new View(parse(vg, undefined, { ast: true }), {
      renderer: 'none',
      expr: expressionInterpreter,
      loader: denyAllVegaLoader as unknown as Loader,
    } as never)
    try {
      const svg = await view.toSVG()
      const resvg = new Resvg(svg, {
        background: 'white',
        fitTo: { mode: 'width', value: Math.min(MAX_WIDTH_PX, 2 * Number(spec.width) || 1280) },
        font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans', sansSerifFamily: 'DejaVu Sans' },
      })
      return { png: resvg.render().asPng(), title: chartTitle(safe) }
    } finally {
      view.finalize()
    }
  } catch (e) {
    console.warn(`[chart] render failed: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
}
