// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { sapHostAdapter } from './host/hostAdapter.js'

installTestEnv(sapHostAdapter)
