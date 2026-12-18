# @snowflake-agents/web-sdk

Embed a Snowflake Cortex agent chat in any web page. The SDK puts an iframe served by your
`web-sdk` edge into a container and answers its bridge requests (token, write-back actions,
events). No runtime dependencies; React is an optional peer used only by `/react`.

## Install

```sh
npm install @snowflake-agents/web-sdk
```

Or load the UMD bundle your edge serves (global `SnowflakeAgents`, defines `<snowflake-agent-chat>`):

```html
<script src="https://agents.example.com/sdk.js"></script>
```

## `mount()`

```ts
import { mount } from '@snowflake-agents/web-sdk'

const chat = mount('#chat', {
  edgeUrl: 'https://agents.example.com',
  agent: 'SUPERSTORE.AGENTS.SUPERSTORE_AGENT',
  getToken: async () => (await fetch('/my-backend/agent-token')).text(), // embedder-jwt or oidc
  context: { region: 'West', segment: 'Consumer' },
  allowedActions: ['setFilter', 'custom:open-order'],
  onAction: async (action) => {
    if (action.kind === 'setFilter') applyFilter(action)
    return { ok: true, message: 'Filter applied' }
  },
  theme: 'auto',
})

await chat.ready
chat.setContext({ region: 'East' })
chat.on('authError', ({ message }) => console.warn(message))
// chat.destroy()
```

| Option | Default | Notes |
|---|---|---|
| `edgeUrl` | required | Edge origin. https only (http for `localhost`/`127.0.0.1`). |
| `agent` | server default | Agent FQN. The server's allow-list still applies. |
| `getToken` | none | Returns a string or `{token, expiresIn}`. Omit in service mode. Called on first mint, on refresh and after a 401. |
| `context` | none | Plain JSON: depth ≤ 4, ≤ 50 keys, ≤ 8 KB. The agent sees it as untrusted page context. |
| `allowedActions` | `[]` | `navigate`, `openUrl`, `setFilter`, `custom:<name>`. Intersected with the server's `WEB_SDK_ACTION_CEILING`. |
| `onAction` | none | Runs each action once per message. Return `{ok, message}` for the chip. The SDK never navigates on its own. |
| `theme` | `auto` | `light`, `dark`, `auto`. |
| `allowMicrophone` | `false` | Grants the iframe the microphone for dictation. |
| `title` | `Snowflake agent chat` | Accessible name of the iframe. |
| `handshakeTimeoutMs` | `15000` | `ready` rejects if the iframe has not said hello by then. |

Events (`handle.on(name, fn)` returns an unsubscribe function): `ready`, `error`, `authError`,
`action`, `threadChange`, `agentChange`.

## Web component

```ts
import { defineSnowflakeAgentChat } from '@snowflake-agents/web-sdk/element'
defineSnowflakeAgentChat() // <snowflake-agent-chat>
```

```html
<snowflake-agent-chat edge-url="https://agents.example.com" agent="DB.SCHEMA.AGENT"
  allowed-actions="setFilter custom:open-order" theme="dark" style="height:600px"></snowflake-agent-chat>
<script>
  const el = document.querySelector('snowflake-agent-chat')
  el.tokenProvider = () => fetch('/my-backend/agent-token').then((r) => r.text())
  el.actionHandler = (action) => ({ ok: true })
  el.context = { region: 'West' }
  el.addEventListener('snowflake-agent:action', (e) => console.log(e.detail))
</script>
```

The token is only ever a property (`tokenProvider`), never an attribute. Changing `agent`, `theme`
or `context` updates the chat in place; changing `edge-url`, `allowed-actions`, `allow-microphone`
or whether a `tokenProvider` is set remounts it. Events are re-dispatched as
`snowflake-agent:<name>` `CustomEvent`s.

## React

```tsx
import { SnowflakeAgentChat } from '@snowflake-agents/web-sdk/react'

<SnowflakeAgentChat
  edgeUrl="https://agents.example.com"
  getToken={getToken}
  context={{ region }}
  allowedActions={['setFilter']}
  onAction={onAction}
  style={{ height: 600 }}
/>
```

`useSnowflakeAgent(options)` returns `{containerRef, handle}` for custom layouts. Callbacks are
read through a ref, so passing new closures does not remount.

## Security model

- The iframe is pinned to the edge origin. The SDK ignores messages from any other origin or
  window and posts nothing until the iframe echoes the nonce from its URL fragment.
- The edge only frames for origins in `ALLOWED_EMBED_ORIGINS` (CSP `frame-ancestors`) and refuses
  to mint a session for any other parent origin.
- The browser never holds the Snowflake service credential or the user's Snowflake token. It
  holds an encrypted, in-memory edge session (no cookies).
- Write-back is default-deny: an action runs only if both the server ceiling and your
  `allowedActions` list it, and your `onAction` decides what it does.
- Your token minter's signing key can assert any user and tenant. Treat it as an admin secret
  and keep token lifetimes short (the edge caps them at `WEB_SDK_JWT_MAX_TTL_S`).

## Monorepo note

Each export has a `"source"` condition pointing at `src/*.ts`. Workspace consumers add `"source"`
to Vite `resolve.conditions` and `customConditions: ["source"]` in tsconfig; npm consumers get
`dist/`.

See `docs/web-sdk/sdk-api.md` in the repository for the full protocol.
