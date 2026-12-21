import type { HostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { createMemoryStorage } from '@snowflake-agents-embed/chat-core/host/storage'
import { getConfig } from '../config.js'
import { renderPowerBiExtension } from '../powerbi/writeback.js'
import { getVisualState } from '../powerbi/visualState.js'

let unauthorizedHandler: (() => Promise<string | null>) | undefined

export function setPowerBiOnUnauthorized(fn: (() => Promise<string | null>) | undefined): void {
  unauthorizedHandler = fn
}

export const powerBiHostAdapter: HostAdapter = {
  platform: 'powerbi',
  productName: 'Snowflake Agents for Power BI (Unofficial)',
  baseUrl: () => getConfig().edgeUrl,
  headers: (token, extra) => {
    const { authMode, sharedSecret } = getConfig()
    return {
      'Content-Type': 'application/json',
      ...(authMode === 'shared-secret'
        ? (sharedSecret ? { 'X-Agents-Session': sharedSecret } : {})
        : (token ? { 'X-Edge-Session': token } : {})),
      ...extra,
    }
  },
  onUnauthorized: () => unauthorizedHandler?.() ?? Promise.resolve(null),
  openExternalUrl: (url) => {
    if (!url.startsWith('https://')) return
    getVisualState().host?.launchUrl?.(url)
  },
  telemetry: (token, event, fields) => {
    fetch(`${powerBiHostAdapter.baseUrl()}/api/telemetry`, {
      method: 'POST',
      headers: powerBiHostAdapter.headers(token),
      body: JSON.stringify({ event, fields }),
    }).catch(() => {})
  },
  storage: createMemoryStorage(),
  renderMessageExtension: (block) => renderPowerBiExtension(block),
}
