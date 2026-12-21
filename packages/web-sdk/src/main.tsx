// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { bootHost } from '@snowflake-agents-embed/chat-core/host/bootHost'
import { selectAgent, startNewThread } from '@snowflake-agents-embed/chat-core/host/threadControls'
import { webSdkHostAdapter } from './host/hostAdapter.js'
import { webSdkShellAdapter } from './host/shellAdapter.js'
import { startEmbed } from './host/embed.js'
import '@snowflake-agents-embed/chat-core/styles/index.css'
import './index.css'

void bootHost({
  adapter: webSdkHostAdapter,
  shell: webSdkShellAdapter,
  init: () => startEmbed({ setAgent: selectAgent, newThread: startNewThread }),
  logTag: '[web-sdk]',
  errorCopy: 'The Snowflake agent could not start. Check that this page embeds it with the Snowflake Agents SDK, then reload.',
})
