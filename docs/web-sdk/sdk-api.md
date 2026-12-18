# Web SDK API reference

`@snowflake-agents/web-sdk` puts a Snowflake Cortex agent chat on any web page. The chat runs in an
iframe served by your edge at `/embed/`. The SDK creates that iframe, answers its sign-in requests
through your `getToken`, passes page context in and hands write-back actions to your `onAction`.

The SDK has no runtime dependencies. It never holds the service PAT or the edge session, and it
never changes your page by itself. In `embedder-jwt` and `oidc` it does pass the user's token from
your `getToken` to the frame, and Snowflake External OAuth accepts that token directly, so it is a
Snowflake credential while it is valid: keep it short-lived.

- [Install](#install)
- [`mount()`](#mount)
- [The `<snowflake-agent-chat>` element](#element)
- [React](#react)
- [Page context](#context)
- [Token contract](#token-contract)
- [Actions (write-back)](#actions)
- [Bridge protocol](#protocol)
- [Security notes](#security)
- [Versioning](#versioning)

<a id="install"></a>
## Install

From npm:

```bash
npm install @snowflake-agents/web-sdk
```

| Import | What it gives you |
|---|---|
| `@snowflake-agents/web-sdk` | `mount()`, types, `checkContext`, `BUILTIN_ACTIONS`, `FILTER_OPS`, `PROTOCOL_VERSION` |
| `@snowflake-agents/web-sdk/element` | `defineSnowflakeAgentChat()`, `SnowflakeAgentChatElement` |
| `@snowflake-agents/web-sdk/react` | `<SnowflakeAgentChat>`, `useSnowflakeAgent()` (React 18 or later, an optional peer) |
| `@snowflake-agents/web-sdk/protocol` | The bridge message types, for tooling and tests |

Or with no build step, from your edge:

```html
<script src="https://agents-edge.example.com/sdk.js"></script>
```

`/sdk.js` is a UMD bundle. It defines the global `SnowflakeAgents` (`mount`,
`defineSnowflakeAgentChat`, `SnowflakeAgentChatElement`, `PROTOCOL_VERSION`) and registers
`<snowflake-agent-chat>`. The edge caches it for 5 minutes (`public, max-age=300`), so an edge
update reaches pages within that time. Pin the npm package when you need a fixed version.

<a id="mount"></a>
## `mount()`

```ts
import { mount } from '@snowflake-agents/web-sdk'

const chat = mount('#agent', {
  edgeUrl: 'https://agents-edge.example.com',
  agent: 'SALES.AGENTS.PIPELINE_AGENT',
  getToken: async () => {
    const r = await fetch('/api/agent-token', { credentials: 'include' })
    return r.json() // { token, expiresIn }
  },
  context: { page: 'account', accountId: '0012x00000ABC' },
  allowedActions: ['setFilter', 'custom:open-order'],
  onAction: (action) => {
    if (action.kind === 'setFilter') return applyFilter(action)
    return { ok: false, message: 'Not supported here.' }
  },
  theme: 'auto',
})

await chat.ready
```

`mount(target, options)` takes an element or a CSS selector. It throws synchronously on a missing
target, a bad `edgeUrl`, an unknown theme or invalid context (see the
[troubleshooting table](web-sdk-troubleshooting.md#w25)).

### Options

| Option | Type | Default | Notes |
|---|---|---|---|
| `edgeUrl` | `string` | required | Your edge origin. https only; http only on `localhost` or `127.0.0.1` |
| `agent` | `string` | the server default | Agent FQN, `DB.SCHEMA.AGENT`. The server still applies its allow-list |
| `getToken` | `TokenProvider` | none | Needed in `embedder-jwt` and `oidc` modes. See [token contract](#token-contract) |
| `context` | `PageContext` | none | See [page context](#context) |
| `allowedActions` | `string[]` | `[]` | Action kinds this page accepts. Empty means no write-back |
| `onAction` | `ActionHandler` | none | Runs each allowed action. See [actions](#actions) |
| `theme` | `'light' \| 'dark' \| 'auto'` | `'auto'` | `auto` follows `prefers-color-scheme` |
| `allowMicrophone` | `boolean` | `false` | Adds `microphone` to the iframe `allow` list and enables dictation |
| `title` | `string` | `'Snowflake agent chat'` | The iframe title, for screen readers |
| `handshakeTimeoutMs` | `number` | `15000` | How long to wait for the embed to say hello |

### Handle

| Member | Notes |
|---|---|
| `iframe` | The iframe element. It fills its container (`width:100%; height:100%`), so size the container |
| `ready` | `Promise<void>`. Resolves after the handshake; rejects on a handshake timeout |
| `setContext(ctx \| null)` | Replaces the page context; `null` clears it. Throws on invalid context |
| `setTheme(mode)` | Switches the theme in place |
| `setAgent(fqn)` | Switches the agent in place |
| `newThread()` | Starts a new conversation |
| `on(name, fn)` | Subscribes to an event. Returns an unsubscribe function |
| `destroy()` | Removes the iframe and all listeners |

### Events

| Event | Detail | When |
|---|---|---|
| `ready` | `{ agent? }` | The handshake finished |
| `error` | `{ message }` | Handshake timeout or an error inside the embed |
| `authError` | `{ message, status? }` | Sign-in failed (bad token, expired session, refused origin) |
| `action` | `{ action, result }` | An action ran, or was refused |
| `threadChange` | `{ threadId: string \| null }` | The user opened or started a thread |
| `agentChange` | `{ agent }` | The user picked another agent |

A listener that throws is logged and does not stop the others.

<a id="element"></a>
## The `<snowflake-agent-chat>` element

```html
<script src="https://agents-edge.example.com/sdk.js"></script>
<snowflake-agent-chat
  edge-url="https://agents-edge.example.com"
  agent="SALES.AGENTS.PIPELINE_AGENT"
  allowed-actions="setFilter custom:open-order"
  theme="auto"
  style="display:block;height:600px"></snowflake-agent-chat>
<script>
  const el = document.querySelector('snowflake-agent-chat')
  el.tokenProvider = () => fetch('/api/agent-token').then((r) => r.json())
  el.actionHandler = (action) => ({ ok: true, message: 'Done.' })
  el.context = { page: 'pipeline' }
  el.addEventListener('snowflake-agent:action', (e) => console.log(e.detail))
</script>
```

With npm, call `defineSnowflakeAgentChat()` from `@snowflake-agents/web-sdk/element` once. Pass a
tag name to register another tag.

| Attribute | Maps to |
|---|---|
| `edge-url` | `edgeUrl` |
| `agent` | `agent` (updates in place) |
| `allowed-actions` | `allowedActions`, space or comma separated |
| `theme` | `theme` (updates in place) |
| `allow-microphone` | `allowMicrophone` (presence means true) |

| Property | Maps to |
|---|---|
| `tokenProvider` | `getToken` |
| `actionHandler` | `onAction` |
| `context` | `context` |

The token provider, action handler and context are properties only, so a token never lands in
the DOM. Events are `CustomEvent`s named `snowflake-agent:<event>` (for example
`snowflake-agent:ready`) with the payload in `detail`. A mount error, such as a bad `edge-url`,
dispatches `snowflake-agent:error`.

Changes to other attributes and properties are batched in a microtask and remount the iframe,
which starts a new session.

<a id="react"></a>
## React

```tsx
import { SnowflakeAgentChat } from '@snowflake-agents/web-sdk/react'

<SnowflakeAgentChat
  style={{ height: 600 }}
  edgeUrl="https://agents-edge.example.com"
  getToken={getToken}
  context={{ region, segment }}
  allowedActions={['setFilter']}
  onAction={handleAction}
  onThreadChange={({ threadId }) => setThread(threadId)}
/>
```

`<SnowflakeAgentChat>` takes every `mount()` option plus `className`, `style` and the callbacks
`onReady`, `onError`, `onAuthError`, `onThreadChange` and `onAgentChange`.

`useSnowflakeAgent(options)` returns `{ containerRef, handle }` for your own container. `handle` is
the [`mount()` handle](#handle), or `null` before mount.

- `context`, `theme` and `agent` update in place.
- A change to `edgeUrl`, `allowMicrophone`, `title`, `allowedActions`, or whether `getToken` is
  set, remounts the iframe.
- Callbacks, `getToken` and `onAction` are read through refs, so inline functions do not remount.

<a id="context"></a>
## Page context

Context tells the agent what the user is looking at. The embed adds it to each question as a
fenced block marked as untrusted page data, so it informs the answer but is not treated as an
instruction.

- A JSON object of strings, numbers, booleans, `null`, arrays and nested objects.
- At most 4 levels deep, 50 keys in total and 8192 bytes as UTF-8 JSON.
- Control characters are stripped.
- Context over a limit is **rejected** (`mount` and `setContext` throw), never truncated.
  `checkContext(value)` runs the same check without throwing.
- The server can turn context off with `WEB_SDK_ALLOW_PAGE_CONTEXT=false`.

Do not put secrets in context. It is sent to the agent and can appear in its answers.

<a id="token-contract"></a>
## Token contract

The edge's `WEB_SDK_AUTH_MODE` decides what `getToken` must return.

| Mode | `getToken` | Identity in Snowflake |
|---|---|---|
| `embedder-jwt` | A JWT your backend signs for the signed-in user | The user whose `LOGIN_NAME` equals `sub`, via External OAuth |
| `oidc` | The user's access token from your IdP | The user your IdP names, via External OAuth |
| `keypair-service`, `pat` | Not called; omit `getToken` | One service user for every viewer, no per-user history |

### `TokenProvider`

```ts
type TokenProvider = () => Promise<string | TokenData> | string | TokenData
interface TokenData { token: string; expiresIn?: number } // seconds
```

The embed calls `getToken` every time it needs a session: on load, before the session expires
(at about 80% of its life) and after a 401. Return a fresh token each time. With a `jti` claim
the edge refuses a reused token; without one, the edge cannot tell a replay from a fresh mint.

If `getToken` throws, the chat shows `This page could not get a sign-in token: <message>.`
Without `getToken` in a per-user mode, it asks the user to contact the site owner. See
[W22](web-sdk-troubleshooting.md#w22).

### `embedder-jwt` claims

| Claim | Rule |
|---|---|
| header `alg` | `RS256` or `ES256` |
| `iss` | Equals `WEB_SDK_JWT_ISSUER` |
| `aud` | Equals `WEB_SDK_JWT_AUDIENCE` |
| `sub` | The user's Snowflake `LOGIN_NAME` (External OAuth maps it) |
| `iat`, `exp` | Required. `exp - iat` at most `WEB_SDK_JWT_MAX_TTL_S` (default 900, maximum 3600). At least 60 s left when the edge sees it. 30 s clock skew allowed. `nbf` honoured |
| `jti` | Optional but strongly recommended. When present, the edge refuses a second use while the token is unexpired (per edge instance, so best effort). A token without `jti` is not replay-checked and can be minted into sessions until it expires |
| `origin` | Optional. When set it must equal the embedding page's origin. `azp` is not checked; use `origin` for origin binding |
| `scp` (or `scope`) | `session:role:<ROLE>` for External OAuth. With tenants, it must include the tenant's role |
| tenant claim | Required when `WEB_SDK_TENANTS` is set. Name from `WEB_SDK_TENANT_CLAIM` (default `tenant`), value `^[a-z0-9_-]{1,64}$` |

The edge verifies the signature with `WEB_SDK_JWT_PUBLIC_KEY` (PEM) or `WEB_SDK_JWT_JWKS_URL`. A
JWKS outage returns 503, not 401.

Minimal Node signer for your backend:

```ts
import { SignJWT, importPKCS8 } from 'jose'

const key = await importPKCS8(process.env.AGENT_SIGNING_KEY!, 'RS256')

export async function agentToken(user: { loginName: string }) {
  const now = Math.floor(Date.now() / 1000)
  const token = await new SignJWT({ scp: 'session:role:PORTAL_AGENT_USER' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer('https://portal.example.com/agents')
    .setAudience('snowflake-agents')
    .setSubject(user.loginName)
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .setJti(crypto.randomUUID())
    .sign(key)
  return { token, expiresIn: 600 }
}
```

Serve it only to a signed-in user, from your own origin. The signing key can sign for any user
and any tenant, so keep it as carefully as an admin password.

### `oidc`

Return an access token issued by `WEB_SDK_OIDC_ISSUER` with audience `WEB_SDK_OIDC_AUDIENCE`.
The edge finds the JWKS through discovery (cached 10 minutes) or `WEB_SDK_OIDC_JWKS_URL`, then
passes the token to Snowflake External OAuth unchanged. The IdP's audience and scopes must
satisfy the External OAuth integration; see [web-sdk-install.md](web-sdk-install.md).

<a id="actions"></a>
## Actions (write-back)

The agent proposes an action in a `web-action` fenced block. The embed checks it and asks your
page to run it. Write-back is default-deny: an action runs only when its kind is in **both**:

1. the server ceiling, `WEB_SDK_ACTION_CEILING` (empty by default), and
2. the page's `allowedActions`.

Custom kinds must be listed by exact name in both. `navigate`, `setFilter` and custom kinds run
automatically, with no confirm step, but only in an answer that streamed in the current page
session, and for at most three actions per answer. `openUrl` always waits for the user's Confirm
click, and so does every action in a thread reopened from history, a forked branch, or past the
cap. An action in the model's reasoning text never runs. Within one mount, the SDK runs a given action from a given message once and refuses
a repeat with `Already applied.`, so make your handler safe to call again after a page reload.

| Kind | Params | Rules |
|---|---|---|
| `navigate` | `{ path }` | A relative path such as `/orders/123`. At most 2000 characters |
| `openUrl` | `{ url }` | An https URL. At most 2000 characters |
| `setFilter` | `{ field, op, value? }` | `field` at most 128 characters. `op` is `eq`, `in`, `range` or `clear` |
| `custom:<name>` | `{ payload? }` | Name `^[a-z][\w-]{0,31}$`; `payload` at most 4096 bytes as JSON |

`setFilter` values:

| `op` | `value` |
|---|---|
| `eq` | One string, number, boolean or `null` |
| `in` | A list of 1 to 100 such values |
| `range` | `[min, max]`; `null` for an open end |
| `clear` | none |

### `ActionHandler`

```ts
type ActionHandler = (
  action: WebAction,                // { kind, ...params }
  meta: { messageId?: string },
) => ActionResult | void | Promise<ActionResult | void>

interface ActionResult { ok: boolean; message?: string }
```

- Return `{ ok, message }`. The chat shows the message on the action chip (at most 500 characters).
- Returning nothing means `{ ok: true }`.
- A throw becomes `{ ok: false, message: <error message> }`.
- The SDK does not navigate or open URLs for you. `navigate` and `openUrl` are requests that your
  handler can follow, check or refuse.

The SDK refuses on your behalf, without calling the handler, when the kind is unknown, the page
does not allow it, there is no handler, or the action already ran. The messages are listed in
[W23](web-sdk-troubleshooting.md#w23).

Every result, including a refusal, is also sent as an `action` event.

<a id="protocol"></a>
## Bridge protocol

You do not need this to use the SDK. It is here for reviewers and for anyone writing another
client. The types are exported from `@snowflake-agents/web-sdk/protocol`.

### Envelope

```ts
{ src: 'snowflake-agents', v: 1, id: string, type?: string, ok?: boolean, data?: unknown, error?: string }
```

- `id` is at most 64 characters. A reply carries the request's `id` plus `ok` and `data` or `error`.
- A message whose major `v` differs from the receiver's is ignored.
- The SDK accepts a message only when `event.origin` is the edge origin and `event.source` is its
  own iframe. The embed accepts only its pinned parent origin and `window.parent`.
- Every request times out after 15 s.

### Handshake

1. The SDK creates a 128-bit random nonce and loads
   `<edge>/embed/?po=<page origin>#n=<nonce>`. The nonce is in the fragment, so it is never sent
   to a server.
2. The embed works out the parent origin from `location.ancestorOrigins` where the browser has it,
   otherwise from `po`. It sends `hello { nonce }` to that origin only.
3. The SDK checks the nonce and replies with `InitData`:
   `{ agent?, allowedActions, theme, context?, allowMicrophone, hasTokenProvider }`.
4. The embed pins the parent origin. Every session mint sends it as `parentOrigin`, and the edge
   checks it against `ALLOWED_EMBED_ORIGINS` (and the tenant's origins).

### Messages

| Direction | Type | Data | Reply |
|---|---|---|---|
| embed → page | `hello` | `{ nonce }` | `InitData` |
| embed → page | `getToken` | none | `TokenData` |
| embed → page | `action` | `{ action, messageId? }` | `ActionResult` |
| embed → page | `event` | `threadChange`, `agentChange`, `authError` or `error` | none |
| page → embed | `setContext` | `PageContext \| null` | none |
| page → embed | `setTheme` | `ThemeMode` | none |
| page → embed | `setAgent` | `string` | none |
| page → embed | `newThread` | none | none |

<a id="security"></a>
## Security notes

- **Origins.** Only pages on `ALLOWED_EMBED_ORIGINS` can frame `/embed/`. The edge enforces this
  twice: CSP `frame-ancestors`, and the `parentOrigin` check on every session mint. Origins are
  https only, never `*` or `null`.
- **Credentials.** The page and the embed hold only an encrypted edge session, in memory. The edge
  attaches the service PAT and forwards the user token server-side. No cookies are used, so
  third-party cookie blocking does not matter.
- **Sandbox.** The iframe is sandboxed with `allow-scripts allow-same-origin allow-forms
  allow-popups allow-popups-to-escape-sandbox allow-downloads` and
  `referrerpolicy="strict-origin"`. The microphone is off unless you set `allowMicrophone`.
- **Firefox.** Firefox has no `ancestorOrigins`, so the embed falls back to `po`. CSP
  `frame-ancestors`, the nonce and the mint-time origin check still stop a page that is not on the
  allow-list.
- **Content.** Treat page context and action payloads as data the agent can see and repeat. Your
  `onAction` handler must validate every action as untrusted input, the same as a form post.
- **Tokens.** Keep embedder JWTs short-lived (the default cap is 15 minutes), give each a `jti`,
  and keep the signing key on your backend only. The token passes through your page's JavaScript
  and Snowflake accepts it directly, so script on your page can use it until it expires.
- **Service modes.** In `pat` and `keypair-service` the origin checks stop other web pages, not
  other clients: anyone who can reach the edge can mint a session with curl and use the service
  identity, whatever login your page has, and every caller shares one thread history. Put the edge
  behind Cloudflare Access, an IP allowlist or a private network; see
  [web-sdk-install.md section 7](web-sdk-install.md#7-auth-modes).

<a id="versioning"></a>
## Versioning

- The package follows semver; changes are in `packages/web-sdk-client/CHANGELOG.md`.
- The bridge protocol has its own major version (`PROTOCOL_VERSION`, now `1`). A new protocol major
  means a new package major. The edge serves the embed and `/sdk.js` together, so the script tag
  always matches its edge.
- With the npm package, update it when you update the edge across a protocol major. Within a
  major, mixed versions work.
