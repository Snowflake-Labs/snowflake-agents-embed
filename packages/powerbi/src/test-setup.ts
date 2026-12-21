import { afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setHostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { resetCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { resetConfig, setConfig } from './config.js'
import { resetVisualState } from './powerbi/visualState.js'
import { powerBiHostAdapter } from './host/hostAdapter.js'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
setHostAdapter(powerBiHostAdapter)

beforeEach(() => {
  resetConfig()
  setConfig({ edgeUrl: 'https://edge.test' })
})

afterEach(() => {
  cleanup()
  resetVisualState()
  resetCachedCeiling()
})
