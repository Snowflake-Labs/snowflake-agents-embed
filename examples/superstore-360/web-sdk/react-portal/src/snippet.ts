// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// What someone puts in their own React app. Placeholder values only: never this demo's own endpoints or agent.
export const EMBED_SNIPPET = `// npm install @snowflake-agents/web-sdk
import { SnowflakeAgentChat } from '@snowflake-agents/web-sdk/react'

<SnowflakeAgentChat
  edgeUrl="https://your-edge.example.com"
  agent="DB.SCHEMA.YOUR_AGENT"
  getToken={() => fetch('/api/agent-token').then((r) => r.json())} // { token, expiresIn }
  context={{ page: 'orders', filters: { region } }}
  allowedActions={['setFilter']}
  onAction={(action) => ({ ok: true, message: 'Filter applied' })}
/>`
