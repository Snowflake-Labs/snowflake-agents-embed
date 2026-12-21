// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { tableauHostAdapter } from './host/hostAdapter.js'

installTestEnv(tableauHostAdapter)
