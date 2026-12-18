// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Script-tag entry (/sdk.js): exposes window.SnowflakeAgents and registers <snowflake-agent-chat>.
import { defineSnowflakeAgentChat } from './element.js'

export { mount } from './mount.js'
export { SnowflakeAgentChatElement, defineSnowflakeAgentChat } from './element.js'
export { PROTOCOL_VERSION } from './protocol.js'

defineSnowflakeAgentChat()
