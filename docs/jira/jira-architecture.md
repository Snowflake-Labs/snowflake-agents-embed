# Jira architecture

How Snowflake Agents for Jira (Unofficial) is put together, and why. Install steps are in
[jira-install.md](jira-install.md); errors by symptom in [jira-troubleshooting.md](jira-troubleshooting.md).

## Contents

1. [Shape](#1-shape)
2. [Why Forge](#2-why-forge)
3. [Surfaces](#3-surfaces)
4. [Identity](#4-identity)
5. [Streaming](#5-streaming)
6. [Write-back](#6-write-back)
7. [Comment bot](#7-comment-bot)
8. [JSM customer portal](#8-jsm-customer-portal)
9. [Credential custody](#9-credential-custody)
10. [Limits](#10-limits)
11. [Verified on a live site](#11-verified-on-a-live-site)

## 1. Shape

```
Jira Cloud (Forge app, private install)          Edge (Cloudflare Worker | Node)        SPCS jira-server
 Custom UI iframe = packages/jira bundle          packages/jira-edge                      packages/jira-server
  issue panel / issue context / global page  ---invokeRemote (FIT + user token)--->  /session/forge
  project page / dashboard gadget / JSM portal   <-- sealed X-Edge-Session ---------
  requestJira() runs jira-action write-back  ---fetch.client SSE + session ------>  /api/*  ----------->  /api/agent/run ...
 Forge triggers (comment, mention)           ---remote endpoint (FIT, 5 s) ------>  /api/jira/events --->  ack, then reply
                                                                                    /.well-known/jwks.json
 Snowflake: EXTERNAL_OAUTH (TYPE = CUSTOM) trusts the edge's RSA key; sub = email -> LOGIN_NAME; role-restricted.
```

| Package | Role |
|---|---|
| `packages/jira` | The SPA: chat-core `AppShell`, a Forge bridge seam (`src/host/forge.ts`), issue/gadget/portal context, the `jira-action` registry, the project settings page and the gadget edit view |
| `packages/jira-edge` | FIT verification, the External OAuth issuer, the edge session, the `/api` proxy and the comment-event filter. Worker (`src/workers`) and Node (`src/node`) adapters |
| `packages/jira-server` | `createCortexHostApp` plus the comment bot (`src/bot`), Jira REST as the app (`src/jira/rest.ts`), Markdown to ADF, chart PNGs and the JSM portal guard (`src/portal.ts`) |
| `packages/edge-core/src/oauth-issuer.ts` | Host-neutral: mints RS256 External OAuth JWTs and serves their JWKS |
| `apps/jira/forge` | The Forge manifest template. The app has no Forge functions |

## 2. Why Forge

Atlassian Connect takes no new apps (no new Marketplace listings since September 2025, end of support
31 January 2027), so a new Jira Cloud app is a Forge app. Forge Custom UI ships our Vite bundle as a
resource and runs it in a sandboxed iframe on an Atlassian CDN origin.

The app runs no Forge functions. Every module that talks to Snowflake has an `endpoint` resolver that
points at the edge, so `invokeRemote` reaches the edge directly with a Forge Invocation Token. The app is
therefore not "Runs on Atlassian" eligible (it has egress), which is expected for anything that calls
Snowflake. Customers can host their own edge and point the remote at it (customer-managed remotes).

## 3. Surfaces

| Module | Surface | Context the agent gets |
|---|---|---|
| `jira:issuePanel`, `jira:issueContext` | An issue | Key, summary, type, status, priority, assignee, due, labels and the description (marked untrusted) |
| `jira:projectPage` | A project | The project key |
| `jira:globalPage` | Apps menu | None |
| `jira:dashboardGadget` | A dashboard | The gadget's JQL and its first 20 matching issues; the edit view sets the JQL and an agent |
| `jiraServiceManagement:portalRequestDetail` | A JSM request, for customers | The request's summary, status and description (off by default, see section 8) |
| `jira:projectSettingsPage` | Project settings | Not a chat: project admins choose the agent and write-back kinds |
| `trigger` on comment events | Any issue comment | The bot (section 7) |

The SPA is one bundle. `main.tsx` picks the settings page or gadget edit view from the Forge context and
otherwise boots the chat; `jira/context.ts` reads what the surface shows. Values from Jira are untrusted:
the preamble strips control characters and code fences and caps each value.

## 4. Identity

`view.getContext()` in the iframe is unsigned, so it is never used for identity. The only signed statement
is the Forge Invocation Token (FIT) on `invokeRemote` and trigger deliveries: an RS256 JWT from
`https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json` with `iss = forge/invocation-token`,
`aud = ari:cloud:ecosystem::app/<uuid>` (the full ARI; a bare UUID never matches), `principal` (the user's
accountId), `app.installationId`, `app.apiBaseUrl`, `app.environment.type`, the calling module
(`app.module.key`, or `context.moduleKey`) and a `jti`. It lives about 25 s.

The edge (`forge-fit.ts`) checks the signature, issuer, audience, expiry, a maximum lifetime, the
installation against `JIRA_ALLOWED_INSTALLATIONS` (empty refuses everything), the environment against
`JIRA_FORGE_ENVIRONMENTS` (default `PRODUCTION`), that `apiBaseUrl` is `https://api.atlassian.com`, and
the `jti` against a replay cache. A JWKS outage is a 503, not a 401.

The signed module key decides what a token may do, never the request body:

| Module key | `/session/forge` | `/api/jira/events` |
|---|---|---|
| `snowflake-agents-issue-panel`, `-issue-context`, `-global-page`, `-project-page`, `-gadget` | Full session (portal only if the body asks for `{surface: "portal"}`, a downgrade) | 403 |
| `snowflake-agents-portal` | Always a portal session; 409 when `JIRA_PORTAL_AUTH_MODE` is off | 403 |
| `snowflake-agents-comments` (the trigger) | 403 | Accepted, only with no `principal` |
| Anything else, or none | 403 | 403 |

Keep the module keys in `apps/jira/forge/manifest.template.yml` in step with `jira-edge/src/modules.ts`.

The FIT cannot be the Snowflake token: it expires in seconds and names an accountId, while Snowflake maps
External OAuth tokens to `LOGIN_NAME`. So in `external-oauth` the edge is a custom External OAuth issuer:

1. `/session/forge` verifies the FIT and resolves the user's `LOGIN_NAME`: `JIRA_USER_MAP` (accountId to
   login name) first, otherwise the email from `/rest/api/3/myself` read with the user's own token
   (`x-forge-oauth-user`, used once and dropped). `/myself` must return the FIT's accountId. A hidden email
   fails closed with a message that says why.
2. `edge-core/oauth-issuer.ts` signs a 10-minute RS256 JWT: `sub` = login name,
   `scp = session:role:AGENTS_JIRA_USER`, `aud` = the account URL, `kid` of the active key.
3. The JWT is sealed into an encrypted edge session (JWE, HKDF key from `EDGE_SESSION_SECRET`), bound to
   the FIT's account and installation. The browser holds only that handle; the edge forwards the JWT as
   `X-User-Access-Token`, and Snowflake verifies it on every call.

The Snowflake integration trusts only the edge's key, maps `sub` to `LOGIN_NAME`, allows only the Jira role
and disables any-role mode. Key rotation publishes the previous key alongside the active one
(`JIRA_OAUTH_PREVIOUS_*`, and `EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2` in Snowflake).

Service modes (`keypair-service`, `pat`, `local-pat`) skip the email lookup; the session carries only the
verified account and installation, and threads are shared by the service identity, as on other hosts.
Anyone who can open an in-Jira module of an allowed installation then uses that one identity, so restrict
the service role to what every Jira user may see, and keep the edge behind Cloudflare Access or an IP
allowlist where you can.

## 5. Streaming

Forge functions, `invokeRemote` and `requestRemote` all return whole responses, so none of them can stream
an answer. The SPA therefore calls the edge directly (`permissions.external.fetch.client` lists the edge)
with the session in `X-Edge-Session`, and the edge streams SSE from SPCS. CORS is granted only to the
origins in `ALLOWED_ORIGIN` (the Custom UI's CDN origin); credentials are a header, never a cookie.

## 6. Write-back

The agent emits fenced `jira-action` JSON; chat-core's write-back registry renders a chip for it. Navigation
(`openIssue`, `searchJql`) runs once by itself; every write (`addComment`, `updateFields`, `createIssue`,
`linkIssues`, `transitionIssue`) waits for the user's **Confirm** click, so a prompt-injected answer cannot
change Jira on its own. Any future kind that opens an arbitrary URL must also wait for a click. Every action
is validated (issue keys, field allowlist, sizes) and pinned to the current issue or project, whatever the
JSON says.

| Kind | What it does | Gated by |
|---|---|---|
| `addComment` | Comment on the current issue | Ceiling ∩ project settings |
| `updateFields` | Summary, labels, priority, due date, assignee | Ceiling ∩ project settings |
| `createIssue` | Issue or sub-task in the current project | Ceiling ∩ project settings |
| `linkIssues` | Link the current issue to another | Ceiling ∩ project settings |
| `transitionIssue` | Move the current issue by transition or status name | Ceiling ∩ project settings |
| `openIssue`, `searchJql` | Navigate only | Ceiling (they change nothing) |

The ceiling is `JIRA_ALLOW_WRITEBACK` and `JIRA_WRITEBACK_KINDS` on the server, published on `/api/config`.
Project settings are a project entity property (`snowflake-agents-embed.settings`) that only project admins
can write, from the app's project settings page; nothing saved means off. Actions run through `requestJira`
as the person chatting, so Jira's own permissions apply.

## 7. Comment bot

Forge delivers `avi:jira:commented:issue` and `avi:jira:mentioned:comment` to the edge's
`/api/jira/events` with a FIT and the app's own Jira token (`x-forge-oauth-system`). The edge accepts only a
FIT from the trigger module (`snowflake-agents-comments`) with no user `principal`, so a browser cannot aim a
UI module's `invokeRemote` at this path. A FIT authenticates the delivery but does not sign its body, so the
edge (`events.ts`):

1. proves the app token is the app's own: `/rest/api/3/myself` must answer `accountType: "app"` before the
   app's accountId is cached (an hour). Any other account drops the event; Jira unreachable is a 503 (Forge
   retries).
2. drops comments that do not ask for the bot: the app must be @mentioned, or the comment must start with
   `JIRA_BOT_TRIGGER` (default `/snowflake`). Ordinary comments never reach Snowflake.
3. re-reads the comment from Jira with the app token and takes the author from there; a mismatch with the
   event, or the app's own comment, is dropped. So is any author whose `accountType` is not `atlassian`:
   JSM portal customers (`customer`) never drive the bot.
4. in `external-oauth`, resolves that author's login name (`JIRA_USER_MAP`, then the email Jira shows the
   app) and mints their External OAuth JWT. A hidden email becomes `X-Jira-Identity-Failure`, and the bot
   replies explaining it.
5. forwards only verified headers to the server; the raw event stays at the edge.

The server (`routes/events.ts`) answers 200 at once (Forge waits 5 s, then retries), dedupes on the comment
id in memory and in the state table, and runs the turn in the background (`bot/turn.ts`): read the comment
(checking the author and its `accountType` again), run the project's agent as the commenter with the issue as context, chain one Cortex thread per issue and
person, apply write-back, attach up to three chart PNGs, and reply in a comment that mentions the commenter,
with tables and sources rendered as ADF.

The reply never reaches a wider audience than the question:

- it copies the trigger comment's `visibility` (a role or group restriction);
- on a JSM service request (project type `service_desk`, or JSM fields on the comment) the bot answers only
  an **internal note** and replies as an internal note (`sd.public.comment` with `internal: true`). A public
  `/snowflake` comment on a request, which a customer could have written, gets a short internal reply asking
  for an internal note and runs nothing. Only agents can write internal notes;
- a bot `addComment` write-back gets the same restriction.

Bot write-back is off unless `JIRA_BOT_WRITEBACK_KINDS` lists kinds, and then each action must also pass the
ceiling, the project's settings and the commenter's own Jira permission for it (a `/permissions/check` on the
issue), because the app token could do more than the person asking. Each action runs once.

`JIRA_STATE_TABLE` holds the dedupe claims and thread links; it is required in production unless
`JIRA_SINGLE_REPLICA=1`.

## 8. JSM customer portal

Portal customers usually have no Snowflake user. With `JIRA_PORTAL_AUTH_MODE=keypair-service` on the edge
and the server, the portal module (`snowflake-agents-portal`, read from the signed FIT) always mints a
portal session, whatever the request body says, and the server runs it as one restricted keypair identity
(`JIRA_PORTAL_SNOWFLAKE_USER`, role `AGENTS_JIRA_PORTAL` with usage on only `JIRA_PORTAL_AGENT_FQN`). With the
portal off, the portal module gets a 409 and nothing else. `{surface: "portal"}` in the body can only
downgrade an in-Jira module to that identity, never upgrade a portal caller.

Cortex scopes threads to the Snowflake credential, so a shared identity would let customers see each
other's threads. The server's portal guard (`src/portal.ts`) prevents it:

- only the chat's own routes answer; anything else (MCP connections, for example) is a 403;
- every thread a customer creates is recorded against their account; lists are filtered to theirs, and
  reading, continuing or deleting any other thread is a 404;
- every run must name the portal agent.

Customers may only comment on their own request (`addComment` through the JSM API), within the ceiling.

## 9. Credential custody

| Credential | Where it lives | Who sees it |
|---|---|---|
| Service PAT (`SPCS_PAT`) | Edge secret | Edge to SPCS ingress only; minted with `ROLE_RESTRICTION` |
| Issuer private key (`JIRA_OAUTH_PRIVATE_KEY`) | Edge secret | Edge only; Snowflake holds the public key |
| User External OAuth JWT | Inside the sealed edge session | Edge to SPCS; never readable by the browser |
| User Jira token (`x-forge-oauth-user`) | One request at the edge | Used once for `/myself`, then dropped |
| App Jira token (`x-forge-oauth-system`) | One event, edge to server | Spent on that reply only; never stored |
| `JIRA_SHARED_SECRET` | Edge and server | Proves a request came through the edge; the server trusts `X-Jira-*` only with it |
| `JIRA_API_KEY` (org admin) | `apps/jira/.env` only | Scripts' read-only site and product checks; never deployed |

## 10. Limits

- Forge resolvers and remote calls time out at 25 s, trigger deliveries at 5 s; the chat stream bypasses
  both. Forge bills by consumption (since 1 January 2026) and allows 100 egress requests per runtime minute.
- The Custom UI iframe has no microphone, so dictation is off.
- Charts in bot replies are PNG attachments; the panel renders them natively.
- Jira Data Center is not supported (it has no Forge).

## 11. Verified on a live site

Checked on a Jira Cloud sandbox and a JSM site on 2026-12-07 (Forge CLI 16.1.0, app in `development`).

| Item | Finding | Consequence |
|---|---|---|
| The Custom UI origin | `https://<hash>.cdn.prod.atlassian-dev.net`, one per installation (the tail of the host is per app and environment, the prefix per site). It stayed the same across redeploys | `ALLOWED_ORIGIN` lists one origin per installation |
| The installation id | `forge install list` prints a bare UUID | The edge accepts it bare or as `ari:cloud:ecosystem::installation/<uuid>` |
| Iframe height | Forge sizes Custom UI iframes to the document; a chat that fills 100% collapsed to its 42 px header, and a `min-height` alone did not help (percentage heights don't resolve against it) | The chat sets an explicit height, `max(640px, 100vh)` (480 px in a gadget) |
| `invokeRemote` session mint | Works from the issue panel, global page, gadget and JSM portal | |
| Streaming through `fetch.client` | Answers stream into the panel | |
| Comment trigger | A `/snowflake` comment reaches the bot; it answers once, mentions the author, and ignores ordinary comments | |
| First Cortex call | `390422`: the container reaches Snowflake from the SPCS NAT | Each External OAuth user, and the portal user, needs a network policy allowing the NAT range |
| Commenter email | The app's token did not see the commenter's email, though `/myself` with the user's token (the panel) did | The bot fails closed with the hidden-email reply unless the commenter is in `JIRA_USER_MAP` |
| Not yet observed | Whether an @mention of the app fires `avi:jira:mentioned:comment` | The trigger prefix works either way |
