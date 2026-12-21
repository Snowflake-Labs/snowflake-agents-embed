# Adding a host

A host is the glue between one embedding surface (Teams, Tableau, Power BI, Sigma, Salesforce,
Slack, ServiceNow, Jira, SAP or the Web SDK) and the shared chat stack. Hosts hold host-specific code only. That means auth
acquisition, theme and context, host actions, and deploy wiring. Everything else comes from
three shared packages:

| Package | Provides |
|---|---|
| `packages/chat-core` | The React chat UI (`AppShell`), hooks, SSE client, and the host seams under `host/` |
| `packages/cortex-server` | The Hono server skeleton, the Cortex agent/thread API routes, Snowflake credentials, guards and crypto primitives |
| `packages/edge-core` | The edge router, the generic `/api` proxy, the encrypted edge session, body caps, security headers, and the Node and Worker adapters |

All three are source-only: they have no build step, and hosts import their TypeScript through
the `exports` map in each `package.json`. CI checks the host/shared split
(`scripts/check-host-seams.mjs`, see [Guardrails](#guardrails)).

Tableau is the worked example throughout. A new host normally adds four packages:

| Package | Example | Role |
|---|---|---|
| SPA | `packages/tableau` | The extension or tab UI, built with Vite |
| Server | `packages/tableau-server` | The SPCS backend that calls Cortex with the right Snowflake credential |
| Edge | `packages/tableau-edge` | Serves the SPA and proxies `/api/*` to SPCS, attaching credentials the browser never sees |
| Deploy | `apps/tableau/` | Dockerfiles, SPCS spec, scripts, e2e |

Other hosts are better references for some patterns:
- a host that signs a JWT for the user: Salesforce (`salesforce-edge`, `/session/jwt`) and the Web SDK (`web-sdk-edge`, `/session/jwt` and `/session/oidc`)
- a bot host with webhooks, a signature gate and an account link: Slack (`slack-edge`, `slack-server`)
- a host whose platform-side code is a separately installed app: ServiceNow (`apps/servicenow/sn-app`, a Fluent scoped app that signs the JWT and runs write-back on the instance)
- a host whose identity assertion cannot be forwarded to Snowflake (it expires in seconds or names the wrong subject):
  Jira, where the edge verifies the Forge Invocation Token and becomes the External OAuth issuer itself
  (`jira-edge/src/forge-fit.ts`, `edge-core/src/oauth-issuer.ts`)
- a bot that must ack within seconds and verifies the event body separately from the request token: Jira
  (`jira-edge/src/events.ts`, `jira-server/src/routes/events.ts`)
- a host whose own system signs the user's JWT with a key the edge pins, after which the edge maps the user and re-issues
  an External OAuth token: SAP (`sap-edge/src/abap-jwt.ts`, `sap-edge/src/issuer.ts` on `edge-core/src/oauth-issuer.ts`)
- several surfaces in one host sharing one bridge: SAP (launchpad plugin, object page section, Work Zone and SAP GUI in
  `apps/sap/abap/ui5/webapp`, `apps/sap/btp` and `apps/sap/abap/gui`, all framing the edge's `/embed/` page)
- a page-side client published to npm: the Web SDK (`web-sdk-client`, see [Guardrails](#guardrails))

## 1. SPA

### Host adapter

`createHostAdapter` (`chat-core/host/createHostAdapter`) builds the `HostAdapter` that chat-core
uses for every request:

```ts
const handle = createHostAdapter({
  platform: 'tableau',                 // free-form string, used for telemetry and thread source
  productName: 'Snowflake Agents for Tableau (Unofficial)',
  dictationBlocked: true,              // the host iframe has no microphone permission
  sessionHeader: 'X-Edge-Session',     // header carrying the token from useAuth()
  authHeaders: (token) => ({ 'X-Edge-Session': token }),  // optional override
  renderMessageExtension: ({ language, text, streaming, autoApplyScope }) =>
    language === 'tableau-action' ? createElement(TableauActionChip, { raw: text, streaming, autoApplyScope }) : null,
})
export const tableauHostAdapter = handle.adapter
export const setTableauOnUnauthorized = handle.setOnUnauthorized
```

It returns `{ adapter, setSession, setOnUnauthorized }`. `setOnUnauthorized` registers the
handler that chat-core calls on a 401, which is where the host re-mints its session.

A `renderMessageExtension` lets a host render a fenced code block of a language it owns as a
host action (Tableau's filter/parameter chip). When it returns non-null, chat-core renders the
element as-is, without the `<pre>`/Copy frame. Use the shared `.host-action-status` and
`.host-action-error` classes for its states.

Pass the block on whole (`(block) => renderMyExtension(block)`, as Salesforce and ServiceNow do), or keep both
`streaming` and `autoApplyScope` if you destructure it. Without `autoApplyScope`, actions never auto-run in a live answer;
Jira shipped that bug. `check:seams` fails a `renderMessageExtension` that destructures the block and drops either field.

See `packages/tableau/src/host/hostAdapter.ts`.

### Shell adapter

`HostShellAdapter` (`chat-core/host/hostShellAdapter`) is the React-side seam:

| Member | Purpose |
|---|---|
| `useAuth(): HostAuthState` | `{ ready, token, error, loading, currentUserName, onRetry, defaultAgentFqn? }` |
| `useTheme()` | The host theme name; chat-core sets `data-host-theme` from it |
| `useShellEffects(ctx)` | Host side effects (deep links, frame resizing). May be empty |
| `buildContextPreamble?()` | Text prepended to each user turn (Tableau: dashboard context and write-back hints) |
| `perUserHistory?` | Whether threads belong to the signed-in user or to a shared service identity |
| `ShareButton?` | Optional share action in the header |

`useTokenRefresh` (`chat-core/host/useTokenRefresh`) carries the shared refresh, retry and dedupe
logic that `useTableauAuth` and `useTeamsAuth` are built on.

See `packages/tableau/src/host/shellAdapter.ts`.

### Boot

`bootHost` (`chat-core/host/bootHost`) awaits an optional `init`, renders `AppShell` inside the
error boundary, and shows the shared boot-error screen if `init` throws:

```ts
void bootHost({
  adapter: tableauHostAdapter,
  shell: tableauShellAdapter,
  init,              // () => Promise<HostBootResult | void>; Tableau runs initializeAsync here
  logTag: '[tableau]',
  errorCopy: 'The Snowflake agent extension failed to start. Reload the dashboard and try again.',
})
```

`init` may return `{ element?, initialAgentFqn?, openThreadId? }` to replace the shell (a Teams
config page, for example) or open a specific agent or thread. Let each step degrade instead of
blocking: outside the host (the e2e harness, a direct load) the chat should still render.

See `packages/tableau/src/main.tsx`.

### Build and test config

- `vite.config.ts` calls `hostViteConfig(...)` from `../chat-core/config/vite.base`. It handles
  the leaked-`VITE_*`-secret guard, font inlining, the dev proxy and the happy-dom test
  environment.
- `tsconfig.json` extends `../chat-core/config/tsconfig.host.json`.
- `chat-core/config/` is the one place a host may import by relative path.

Declare `@snowflake-agents-embed/chat-core` as a dependency, plus only the packages the host
imports directly.

**Allowed chat-core imports:** `host/*`, `api/*`, `types/*` and `styles/*`. `test/*` is also
allowed, from test files only. Anything else (`hooks/`, `components/` internals) is chat-core's
private surface. If a host needs it, add a seam instead. A host that renders agent charts outside
`AppShell` (a server-side PNG, for example) imports `sanitizeChartSpec` and `denyAllVegaLoader`
from `chat-core/host/chartSpec`, which is DOM-free.

## 2. Server

A host server is a `HostBackendAdapter` passed to `createCortexHostApp`
(`cortex-server/http/app`):

```ts
export function buildApp(config: Config): Hono {
  return createCortexHostApp({
    config,
    host: { originApp: 'agents_tableau', credentials: tableauCredentialResolver(config) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session'],
    securityHeaders: SECURITY_HEADERS,
    ipLimitExempt: (path) => path.startsWith('/oauth/'),
    hostMiddleware: registerOAuthLimits,
    hostRoutes: (app) => registerOAuthRoutes(app, config),
  })
}
```

`createCortexHostApp` provides:
- CORS
- per-IP and per-token rate limits
- `/healthz`
- error mapping, with a timeout mapped to 504
- security headers
- a 64KB default JSON body cap
- the Cortex API routes

`originApp` (at most 16 bytes) tags queries for attribution. The other `*Exempt`, `corsCredentials`,
`hostMiddleware` and `hostRoutes` options are for host-specific routes such as Tableau's OAuth broker.

**Credentials.** The host's main job is a `SnowflakeCredentialResolver`
(`cortex-server/host/credentialResolver`). Its `resolve(c)` turns a request into
`{ token, tokenType }` or `{ error, status }`. Tableau's resolver (`tableau-server/src/lib/auth.ts`)
handles four modes:
- OAuth: maps a broker sid to the user's token
- PAT: returns the service PAT
- keypair-service: signs a key-pair JWT with `signSnowflakeKeyPairJwt`
- in every service mode: checks the edge-only `X-Agents-Session` with `safeEqual`

**Config guards** (`cortex-server/config/*`):
- `assertNotInsecureInProduction` and `resolveBindHost` refuse local auth modes in production or
  on a non-loopback bind.
- `parseOriginList` and `parseHttpsOrigins` parse `ALLOWED_ORIGIN(S)`.
- `loadDotEnv({ appDir })` reads only `apps/<host>/.env`.

Keep existing error messages when you move code onto these helpers.

## 3. Edge

The edge serves the SPA and is the only place credentials are attached. The browser holds an
encrypted edge session and nothing else.

### Session

`createEdgeSessionCodec` (`edge-core/edge-session`) seals host claims into a JWE whose key is
derived from `EDGE_SESSION_SECRET` with HKDF:

```ts
const codec = createEdgeSessionCodec<TableauSession>({
  issuer: 'agents-embed-tableau-edge',
  salt: 'agents-embed-tableau-edge',   // a distinct salt per host: one host's session never opens on another
  info: 'edge-session/v1',
  encode: (s) => (s.m === 'oauth' ? { m: 'oauth', sft: s.sid } : { m: 'svc', o: s.origin }),
  decode: (p) => /* validate and return the claims, or null */,
})
```

Use `edgeSessionTtlS(tokenTtl)` to cap the TTL. A new host must pick its own issuer and salt.
Never change an existing host's values: that would invalidate every live session (Teams pins
its values with a fixture test).

Mint sessions on host-specific `POST` routes. Tableau uses `/session/oauth` and `/session/service`
(`tableau-edge/src/session.ts`). A mint route should require all of:
- the edge config is present
- `EDGE_SESSION_SECRET` is set
- the request has an allow-listed, non-null `Origin`
- the body is under its cap (`readTextCapped`)

### Account link (bot hosts)

A host whose bot path carries no user token links each user once in the browser and keeps a sealed
refresh token at the edge. `createAccountLink` (`edge-core/account-link`) gives identity-bound link
codes, single-use `consumeJti`, HKDF-sealed records under `<prefix>:<t>:<u>` and `getLinkedToken`
with a host-supplied refresh function (throw `PermanentRefreshError` to unlink,
`TransientRefreshError` to keep the link). `createOAuthStateCodec` and `createPkcePair` cover the
browser OAuth round trip. Pick a distinct issuer and salt per host. The self-hosted Node edge stores
links with `openSqliteKv` (`edge-core/sqlite-kv`); the Worker uses a KV namespace. Slack is the
worked example: `slack-edge/src/session.ts` builds the link with issuer and salt
`agents-embed-slack-link`, and `slack-edge/src/link.ts` runs Sign in with Slack and then the
Snowflake or Entra round trip (see [slack-architecture.md](slack/slack-architecture.md#account-link)).
Teams predates this module and keeps its own `teams-edge/src/core/bot-link.ts`.

### API handler and router

`createApiHandler` (`edge-core/api-proxy`) runs the shared pipeline:
1. required secrets
2. origin policy
3. body cap (streaming, 413 with `Connection: close`)
4. your `authenticate`
5. `forwardToSpcs`, which attaches `SPCS_PAT` and strips client-sent `X-Agents-Session`,
   `X-Link-Code` and `X-Bot-Auth`

`authenticate` returns a `Response` to refuse the request, or an `ApiAuthResult`:
`{ userToken?, extraHeaders?, body?, onUpstream? }`.

```ts
export const handleTableauProxy = createApiHandler<TableauEdgeEnv>({
  originPolicy: tableauOriginPolicy,
  maxBodyBytes: ({ pathname }) => (isOAuthPath(pathname) ? 4096 : 1_000_000),
  authenticate: authenticateTableau,   // opens X-Edge-Session; 401 before any credential is attached
  oauthNavigation: isOAuthNavigation,
  decorate,                            // optional response tweak (CORS on /api/config)
})

export const route = createRoute<TableauEdgeEnv>({
  handleApi: handleTableauProxy,
  postRoutes: { '/session/oauth': handleOAuthSession, '/session/service': handleServiceSession },
  extraApiPrefixes: ['/oauth'],
})
```

See `packages/tableau-edge/src/proxy.ts`.

### Runtimes

The same `route` runs on two runtimes:

| Runtime | Entry | Built with |
|---|---|---|
| Cloudflare Worker | `src/workers/index.ts` | `createWorkerApp({ route, requireBotVerify, healthz, securityHeaders })`. `requireBotVerify` may be a function of the network mode |
| Self-hosted Node | `src/node/app.ts`, `config.ts`, `server.ts` | `createNodeEdgeApp({ route, env, publicOrigin, staticDir, trustedProxyHops, requireBotVerify, securityHeaders, reservedPrefixes, ... })` and `loadBaseNodeConfig` |

Build host security headers with `buildSecurityHeaders` (`edge-core/security-headers`). See
`tableau-edge/src/csp.ts`, which keeps the Tableau Desktop QtWebEngine exemption.

Keep `requireBotVerify` on for any host that has a bot path.

### Honest scope of service-mode sessions

Some hosts give the extension no identity token. Tableau Extensions in `pat`, `local-pat` and
`keypair-service` mode are one example. An edge session minted there proves only three things:
- the caller passed the origin gate
- the session has not expired (at most an hour)
- the secret has not been rotated (rotating `EDGE_SESSION_SECRET` revokes every session)

It does not authenticate a person, and every viewer shares the service identity. Document this
in the host's install guide. Set `perUserHistory: false` unless each viewer presents their own
Snowflake token.

## 4. Deploy and scripts

Scripts under `apps/<host>/scripts/` source the shared lib in `scripts/lib/` rather than copying it:

| File | Provides |
|---|---|
| `env.sh` | `envval KEY` reads one key from `$ENV_FILE` (`apps/<host>/.env`) without sourcing the file |
| `log.sh` | `step`, `info`, `warn`, `die` |
| `snow.sh` | `snow_sql`, `snow_registry_login` |
| `preflight.sh` | `require_node_modules`, `reject_pages_dev_host`, `require_worker`, `resolve_worker_name` |
| `manifest.sh` | `manifest_add`, `manifest_each_reverse`: the run manifest (`$MANIFEST_FILE`) that a teardown reads |
| `guard.sh` | `require_run_id`, `require_not_protected`, `require_e2e_name`, `require_account_match`: guards for scripts that delete |
| `env-write.sh` | `ENV_SET_VAL=… env_set FILE KEY`: the only way scripts write `.env` (value never in argv; mktemp, `mv`, 0600) |
| `pat.sh` | `pat_main`: the body of every `mint-svc-pat.sh` (ROLE_RESTRICTION, account match, `--replace`, stale `SPCS_PAT`) |
| `svc-policy.sh` | `svc_policy_main`: the body of every `set-svc-network-policy.sh` (Cloudflare + `--nat-cidr`; see [spcs-nat.md](spcs-nat.md)) |
| `policy-detach.sh` | `detach_and_drop_policy NAME PREFIX...`: teardowns drop network policies only through this |
| `role-grants.sh` | `save_role_grants`, `replay_role_grants` (CLI: `scripts/role-grants.sh save\|replay --host <host>`) |
| `live-checks.sh` | `live_snowflake_checks ROLE AGENT SVC_USER SERVICE`: the Snowflake half of `validate-env.sh --live` |

`mint-svc-pat.sh` and `set-svc-network-policy.sh` are thin wrappers: they set the host's names (`HOST_PREFIX`, `POLICY`,
`DEFAULT_USER`, `PAT_NAME`, `ROLE`) and call the lib, so a fix lands on every host at once. `snow_sql` uses the `.env`'s
`SNOWFLAKE_CONNECTION` when no `-c` is given; call it rather than `snow sql`. `scripts/lib/tests/dry-run.sh` tests the
libs. Each host's `scripts/tests/dry-run.sh` tests its wrappers and scripts against stubs. `npm run check:pr` runs both.

A host that creates throwaway e2e stacks also adds a `scripts/lib/` file that derives the run's names in one place
(`apps/tableau/scripts/lib/e2e-names.sh`, `apps/teams/scripts/lib/names.sh`) and a `scripts/teardown.sh`
(`plan` by default, `down --yes`) that uses those names.

```bash
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"
```

Follow the repo rules for scripts: read only the host's `.env`, fail loudly, never print a
secret, and never change an existing resource without an explicit flag.

**Dockerfiles.** Each host has a server image and an edge image, each with a `builder` and a
`runner` stage (see `apps/tableau/Dockerfile` and `apps/tableau/edge.Dockerfile`).
- The runner copies the `package.json` and `src/` of each shared package the runtime uses, and
  nothing else. The only exception is the SPA `dist/` the image serves.
- The runner reinstalls with `npm ci --omit=dev -w packages/<runtime>
  --include-workspace-root=false`.
- The runner ends with `USER node`.

Add the new images to `IMAGES` in `scripts/check-docker-copy.py`, and add a CI workflow that
builds them.

## Guardrails

`npm run check:seams` runs both checks locally. In the maintainers' internal repo, `ci-shared.yml` (host-seams job) also runs
them before the image builds; the workflows are not published to Snowflake-Labs.

`scripts/check-host-seams.mjs` checks the following:
- **Host imports.** A host imports shared packages only through their `exports` map, never
  through a `src/` path or a relative path (except `chat-core/config/`). From chat-core it
  imports only the public seams listed above. A host never imports another host.
- **Shared packages stay host-neutral.**
  - chat-core, cortex-server and edge-core import no host package.
  - They name no host outside comments and tests.
  - `HOST_NAME_ALLOWLIST` is the short, justified exception list. Today it holds the pinned
    Microsoft Teams client app IDs in `cortex-server/src/auth/entra-token.ts` and two test fixtures
    (`chat-core/src/test/identities.ts`, `cortex-server/src/test/identities.ts`) that name the demo `JIRA_MCP`
    connector, not the Jira host.
  - If host-specific behaviour is needed in shared code, add a parameter or a seam and let the
    host pass the value in.
- **LOC budgets.** Each host's non-test `src/` must stay under its `LOC_BUDGET` entry. A new host
  gets the default (1500) until you add an entry. Raise a budget only with a reason in the PR.
- **Published client.** `packages/web-sdk-client` (`@snowflake-agents/web-sdk`) is the one package
  published to npm, so it imports no workspace package and nothing outside its own directory.
  Only `web-sdk` and `web-sdk-edge` may import it, and only through its `exports` map. A new host
  that needs a page-side client follows the same rule: the client owns the bridge protocol, and
  the SPA imports only its `protocol` subpath.

`scripts/check-docker-copy.py` checks each host image:
- it copies only the workspaces its runtime package uses
- the builder copies only the manifests it builds
- the runner ends as `USER node`

## Checklist

1. SPA:
   - `createHostAdapter`
   - a `HostShellAdapter`
   - `bootHost`
   - `hostViteConfig` and `tsconfig.host.json`
2. Server:
   - a `SnowflakeCredentialResolver`
   - `createCortexHostApp` with a unique `originApp`
   - config guards for local auth modes
3. Edge:
   - a session codec with its own issuer and salt
   - mint routes
   - `createApiHandler` and `createRoute`
   - the Worker and/or Node entry
   - security headers
4. Deploy:
   - `apps/<host>/` scripts sourcing `scripts/lib/`
   - server and edge Dockerfiles, registered in `check-docker-copy.py`
   - a CI workflow
   - an `env.privatelink` Worker env with the `SPCS_VPC` binding, and a `<host>-private-connectivity.md` delta that links to [private-connectivity.md](private-connectivity.md)
5. Run `npm run typecheck && npm test && npm run lint && npm run check:seams`.
6. Write `docs/<host>/` in the standard layout ([install-guide.md § 9](install-guide.md#9-adding-a-host-to-this-guide)), including the session scope for any service mode, and add rows to the install-guide host matrix, skills table and (if the host ships a Native App) Path B table.
7. Document authentication: add a section to [authentication-patterns.md](authentication-patterns.md) using its per-host template, plus rows in its cross-host matrix and lifetime summary. See [Adding a host to this page](authentication-patterns.md#adding-a-host-to-this-page).
