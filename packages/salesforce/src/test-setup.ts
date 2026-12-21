// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { salesforceHostAdapter } from './host/hostAdapter.js'

installTestEnv(salesforceHostAdapter)
