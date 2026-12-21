import { denyAllVegaLoader } from './sanitizeChartSpec.js'

/** Shared vega-embed options. `ast: true` uses vega-interpreter so charts render under CSP `script-src 'self'` (no eval). */
export const vegaEmbedOptions = {
  actions: false as const,
  renderer: 'svg' as const,
  mode: 'vega-lite' as const,
  ast: true,
  loader: denyAllVegaLoader as never,
}
