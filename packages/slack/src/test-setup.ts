import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setHostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { slackHostAdapter } from './host/hostAdapter.js'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
setHostAdapter(slackHostAdapter)

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})
