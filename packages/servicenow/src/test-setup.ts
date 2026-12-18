// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { servicenowHostAdapter } from './host/hostAdapter.js'

installTestEnv(servicenowHostAdapter)
