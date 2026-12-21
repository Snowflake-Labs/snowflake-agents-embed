// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { webSdkHostAdapter } from './host/hostAdapter.js'

installTestEnv(webSdkHostAdapter)
