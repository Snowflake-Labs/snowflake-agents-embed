// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { jiraHostAdapter } from './host/hostAdapter.js'

installTestEnv(jiraHostAdapter)
