# Web SDK install guide

The Snowflake Agents web SDK embeds the chat in any web page you control: an internal portal, a SaaS product, an intranet. Your page
loads `@snowflake-agents/web-sdk` (from npm, or `<edge>/sdk.js`) and calls `mount()`, or places `<snowflake-agent-chat>`. The SDK
frames the chat page `/embed/`, which an edge (Cloudflare Worker or self-hosted Node) serves in front of an SPCS service. Complete
the [master install guide](../install-guide.md) first (Snowflake account, Cortex agent). There is no Native App and no setup wizard;
configuration is `apps/web-sdk/.env` (copy `apps/web-sdk/.env.example`). See also
[authentication-patterns.md](../authentication-patterns.md#web-sdk).

Cortex Code operators: [`skills/web-sdk-deploy`](../../skills/web-sdk-deploy/SKILL.md),
[`skills/web-sdk-deploy-edge-node`](../../skills/web-sdk-deploy-edge-node/SKILL.md) (self-hosted Node edge) and
[`skills/web-sdk-teardown`](../../skills/web-sdk-teardown/SKILL.md). Scripts under `apps/web-sdk/scripts/` are invoked with `bash`.

Other web SDK docs:

- [sdk-api.md](sdk-api.md): the embedder API (`mount()`, the element, React, events, actions, token contract).
- [web-sdk-troubleshooting.md](web-sdk-troubleshooting.md): symptom-driven fixes, by ID (`W1`..).
- [web-sdk-private-connectivity.md](web-sdk-private-connectivity.md): `hybrid` and `privatelink` network modes.
- [`examples/superstore-360/web-sdk/`](../../examples/superstore-360/web-sdk/README.md): a plain HTML page and a React portal.

> **Validation status.** Unit tests, the Playwright `harness` and `edge-local` suites, the scripts' dry run, the Worker dry-run
> bundle and both Docker images run in CI. The examples were run against the local stack (`local-stack.sh`). **The live deploy
> (SPCS, Worker, External OAuth) has not been run end to end yet**; treat the first install as a pilot.
> **Not tested or supported:** embedding inside another iframe-based host (Teams, Salesforce, Power BI: use their own hosts),
> mobile web views, and IdP token exchange (RFC 8693 / OBO) in `oidc` mode. See [Platform constraints](#2-platform-constraints).

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Platform constraints](#2-platform-constraints)
3. [How it fits together](#3-how-it-fits-together)
4. [Install (Path A)](#4-install-path-a)
5. [Updates](#5-updates)
6. [Per-environment checklist](#6-per-environment-checklist)
7. [Auth modes](#7-auth-modes)
8. [Network modes](#8-network-modes)
9. [Write-back and admin ceiling](#9-write-back-and-admin-ceiling)
10. [Verify](#10-verify)
11. [Operations](#11-operations)
12. [Tear down](#12-tear-down)
13. [Multi-tenant installs](#13-multi-tenant-installs)

- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e](#appendix-b-e2e)
- [Appendix C. Environment reference](#appendix-c-environment-reference)

## 1. Prerequisites

On top of the [master install guide](../install-guide.md) prerequisites:

| Tool / access | Notes |
|---|---|
| A page you control, on https | Its origin goes in `ALLOWED_EMBED_ORIGINS`. In `embedder-jwt` mode you also need a backend that knows who is signed in and can sign a JWT for them. |
| `snow` CLI | A connection with ACCOUNTADMIN (bootstrap, secrets, network policy, integration) and SYSADMIN (the service). |
| Docker | Builds and pushes the `linux/amd64` server image (buildx on Apple silicon). Must be running before `deploy-spcs.sh`. |
| Cloudflare account and `wrangler` | `npx wrangler login` once. Hosts the edge Worker `agents-embed-web-sdk`. Self-hosted instead: [`web-sdk-deploy-edge-node`](../../skills/web-sdk-deploy-edge-node/SKILL.md). |
| Node 22+ | Builds the SDK, the embed page and the edge, and runs `wrangler`. |
| `openssl` | `dev-keygen.sh` and `set-edge-secrets.sh`. |
| A Cortex agent | `AGENTS_WEBSDK_USER` (or each tenant's role) needs `USAGE` on the agent, its database and schema, and on its tools (semantic views, warehouse, MCP connectors). |

Do not run another host's scripts for a web SDK install: it has its own database (`AGENTS_WEBSDK_APP_DB`), pool
(`AGENTS_WEBSDK_APP_POOL`), service user (`AGENTS_WEBSDK_SVC`) and Worker.

## 2. Platform constraints

- **The chat runs on the edge origin, in an iframe.** Your page never runs the chat code and never sees the service PAT or the
  edge session. In `embedder-jwt` and `oidc` it does hold the user's token briefly (your `getToken` returns it), and Snowflake
  External OAuth accepts that token directly, so treat it as a Snowflake credential for its lifetime.
  The SDK sets the frame to `<edge>/embed/?po=<your origin>#n=<nonce>` with
  `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"` and
  `referrerpolicy="strict-origin"`.
- **Framing is pinned twice.** The edge sends `Content-Security-Policy: frame-ancestors <ALLOWED_EMBED_ORIGINS>` on `/embed/`, so
  a browser refuses to render it anywhere else. At sign-in the edge also checks the parent origin against the same list. Both
  checks stop other web pages, not other clients: curl can send any `Origin`, and the list is public in that CSP header.
- **The two sides talk over `postMessage`.** The page answers `hello` (with the nonce), `getToken` and `action`; it pushes
  `setContext`, `setTheme`, `setAgent` and `newThread`. Both sides pin the other's exact origin and window, requests time out
  after 15 s, and nothing is posted with `'*'`. The protocol is versioned; see [sdk-api.md](sdk-api.md#protocol).
- **No third-party cookies.** The edge session lives in the frame's memory and every request sends `credentials: 'omit'`, so
  Safari ITP and Chrome's cookie phase-out do not affect it. A reload signs in again through `getToken`.
- **Firefox has no `location.ancestorOrigins`.** The frame then reads the parent origin from `po`, which a hostile page could
  set. CSP `frame-ancestors`, the nonce handshake and the mint-time origin check still hold, so a spoofed `po` gets a frame that
  does not render or a 403.
- **The microphone is opt-in.** The frame gets `allow="microphone"` only when the page passes `allowMicrophone: true`;
  otherwise dictation is hidden.
- **Snowflake External OAuth takes an RSA key.** The edge verifies RS256 and ES256, but the same token goes on to Snowflake, so
  sign with RS256 in `embedder-jwt` mode.

## 3. How it fits together

- Your page loads the SDK and mounts the chat. The SDK frames `/embed/` from the edge and answers the frame's requests.
- In `embedder-jwt` mode the frame asks the page for a token (`getToken`). Your page asks your backend, which signs a short-lived
  JWT for the signed-in user. In `oidc` mode `getToken` returns the user's IdP access token instead.
- The frame posts the token to the edge `/session/jwt` (or `/session/oidc`), same-origin. The edge verifies it and seals it in an
  encrypted edge session bound to your page's origin. Service modes (`pat`, `keypair-service`) use `/session/service` with no token.
- The frame calls `/api/*` with `X-Edge-Session`. The edge proxies to SPCS, attaches the service PAT and forwards the user's token,
  which the container uses to call Cortex as that user.
- Page context (`setContext`) goes to the agent as untrusted context. Actions the agent proposes go back to your page's
  `onAction`, which decides what happens.

```
your page ──SDK mount()──postMessage──▶ <edge>/embed/ (chat SPA, edge origin)
   │ getToken: your backend signs a JWT         │ X-Edge-Session (same-origin)
   ▼                                            ▼
 your IdP / signing key            edge (Worker / Node) ──SPCS_PAT──▶ SPCS AGENTS_WEBSDK ──▶ Cortex
                                                         (user's token → External OAuth)
```

## 4. Install (Path A)

Run from the repo root. Every script reads only `apps/web-sdk/.env`, fails loudly, and never modifies an existing resource
without a flag. Start with:

```bash
cp apps/web-sdk/.env.example apps/web-sdk/.env && chmod 600 apps/web-sdk/.env
# fill the required keys (the file explains each), then:
bash apps/web-sdk/scripts/validate-env.sh
```

Keep comments in `.env` on their own line: the scripts read everything after `=` as the value.

1. **Bootstrap Snowflake.** Run `apps/web-sdk/scripts/bootstrap-snowflake.sql` as ACCOUNTADMIN
   (`snow sql -c <conn> -f apps/web-sdk/scripts/bootstrap-snowflake.sql`). It is idempotent and creates the database
   `AGENTS_WEBSDK_APP_DB` (schemas `PUBLIC` and `CONFIG`), `PUBLIC.IMAGE_REPO`, the pool `AGENTS_WEBSDK_APP_POOL`, the egress rule
   `PUBLIC.SF_EGRESS` and integration `AGENTS_WEBSDK_EAI`, the `CONFIG` secrets, the role `AGENTS_WEBSDK_USER` and the service
   user `AGENTS_WEBSDK_SVC`, and grants SYSADMIN what it needs to own the service.

2. **Create the edge PAT** for the service user.

   ```bash
   bash apps/web-sdk/scripts/mint-svc-pat.sh -c <conn>            # plan: prints the statement
   bash apps/web-sdk/scripts/mint-svc-pat.sh -c <conn> --apply
   ```

   It runs `ALTER USER AGENTS_WEBSDK_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_WEBSDK_EDGE ROLE_RESTRICTION = 'AGENTS_WEBSDK_USER'
   DAYS_TO_EXPIRY = 90` and writes the token to `SPCS_PAT` without printing it. It refuses when `SPCS_PAT` is already set or the
   token exists; `--replace` removes the old token and mints a new one. Snowflake refuses a PAT for a user without a network
   policy, so do step 3 before you use it.

3. **Restrict the service user's network policy.**

   ```bash
   bash apps/web-sdk/scripts/set-svc-network-policy.sh -c <conn>          # dry run: prints the policy
   bash apps/web-sdk/scripts/set-svc-network-policy.sh -c <conn> --apply
   ```

   The policy `AGENTS_WEBSDK_INGRESS_POLICY` allows Cloudflare's published ranges plus the SPCS NAT range the container calls
   Snowflake from ([SPCS NAT egress](../spcs-nat.md)). On a first install the NAT range is unknown: apply, run step 5, and if the
   first chat fails with 390422 re-run the script. It prints each IP that `LOGIN_HISTORY` or the service log shows as refused as a
   candidate /24 but does not add it: check it is the pool
   NAT, then pass `--nat-cidr <a.b.c.0/24>` (or `--allow-observed`). A re-run keeps CIDRs already on the policy. Account-level policies are never touched.

4. **Fill the container secrets.** Set `WEB_SDK_EDGE_URL` first: the Worker is deployed in step 6, but its URL is known in advance
   (`https://<EDGE_WORKER_NAME>.<account>.workers.dev`, default name `agents-embed-web-sdk`).

   ```bash
   bash apps/web-sdk/scripts/fill-secrets.sh -c <conn>          # dry run: lists keys as set or empty, never values
   bash apps/web-sdk/scripts/fill-secrets.sh -c <conn> --apply
   ```

   It writes `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST`, `ALLOWED_ORIGINS` (from `WEB_SDK_EDGE_URL`: the container's allowed origin is
   the edge, not your page), `WEB_SDK_SHARED_SECRET`, `SNOWFLAKE_PAT`, and when set `SNOWFLAKE_PRIVATE_KEY` (`keypair-service`) and
   `WEB_SDK_TENANTS`, to `AGENTS_WEBSDK_APP_DB.CONFIG` as ACCOUNTADMIN, through a mode-600 temp file removed on exit. In
   `embedder-jwt` and `oidc` leave `SNOWFLAKE_PAT` empty. If the edge origin changes later, re-run this step with `--restart`.

5. **Create the service.**

   ```bash
   bash apps/web-sdk/scripts/deploy-spcs.sh --create -c <conn>
   ```

   It builds and pushes the image, renders `apps/web-sdk/service_spec.yml` from `.env` (account, auth mode, tenants, and for
   `keypair-service` the key mount) and runs `CREATE SERVICE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK` as SYSADMIN, then waits
   for `READY`. It also grants the service role `!ALL_ENDPOINTS_USAGE` to `AGENTS_WEBSDK_USER`, so the edge PAT can reach the
   ingress, and writes the ingress URL to `SPCS_BASE`, replacing an older value from a dropped service. It refuses
   an existing service; later deploys drop `--create` and pin the image digest. The closing smoke test is skipped until the edge
   exists; run `smoke-test.sh` after step 6.

6. **Deploy the edge.**

   ```bash
   bash apps/web-sdk/scripts/set-edge-secrets.sh --create
   bash apps/web-sdk/scripts/deploy-edge.sh --create
   ```

   `set-edge-secrets.sh` generates `EDGE_SESSION_SECRET` (and `WEB_SDK_SHARED_SECRET` in service modes) if empty and pushes the
   edge secrets without echoing them. `deploy-edge.sh` builds the SDK, the embed page and the edge assets, then deploys. Check that
   `WEB_SDK_EDGE_URL` is the Worker's https origin; if it is not, fix it and re-run `fill-secrets.sh --apply --restart`. For `hybrid` or `privatelink` pass
   the flag to both scripts ([Network modes](#8-network-modes)). Self-hosted Node edge:
   [`web-sdk-deploy-edge-node`](../../skills/web-sdk-deploy-edge-node/SKILL.md).

7. **`embedder-jwt` or `oidc` only: create the External OAuth integration.**
   - `embedder-jwt`: put your backend's issuer and audience in `WEB_SDK_JWT_ISSUER` and `WEB_SDK_JWT_AUDIENCE`, and its public key
     in `WEB_SDK_JWT_PUBLIC_KEY` (PEM) or a JWKS URL in `WEB_SDK_JWT_JWKS_URL`. To try it with a dev key,
     `bash apps/web-sdk/scripts/dev-keygen.sh` writes a key pair to `apps/web-sdk/.keys/` (gitignored) and fills
     `WEB_SDK_JWT_PUBLIC_KEY`. Then:

     ```bash
     bash apps/web-sdk/scripts/create-oauth-integration.sh -c <conn>            # dry run: prints the SQL
     bash apps/web-sdk/scripts/create-oauth-integration.sh -c <conn> --apply    # as ACCOUNTADMIN, after the account check
     ```

     It creates `AGENTS_WEBSDK_EXTOAUTH` (`EXTERNAL_OAUTH_TYPE = CUSTOM`, `sub` mapped to `LOGIN_NAME`, roles from `scp`,
     `EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE'`, admin roles blocked) and leaves an existing integration alone. `--update`
     changes the issuer, audience or key of an existing one, for example after a key rotation.

   - `oidc`: create the integration for your IdP (`EXTERNAL_OAUTH_TYPE = AZURE`, `OKTA` or `CUSTOM` with
     `EXTERNAL_OAUTH_JWS_KEYS_URL = '<the issuer's jwks_uri>'`), with `WEB_SDK_OIDC_AUDIENCE` in the audience list and a user
     mapping claim your IdP's access tokens carry. Set `WEB_SDK_OIDC_ISSUER` and `WEB_SDK_OIDC_AUDIENCE`; the edge discovers the
     JWKS from the issuer unless `WEB_SDK_OIDC_JWKS_URL` is set.

   Re-run `set-edge-secrets.sh` and `deploy-edge.sh` so the edge has the issuer, audience and key.

8. **Grant users access.** Each Snowflake user a token maps to needs `AGENTS_WEBSDK_USER` (`GRANT ROLE AGENTS_WEBSDK_USER TO USER
   <user>`) and a network policy that allows the SPCS NAT range ([Network modes](#8-network-modes)): for an `AGENTS_WEBSDK_*` user
   such as the demo user, `bash apps/web-sdk/scripts/set-svc-network-policy.sh --user AGENTS_WEBSDK_DEMO_USER --apply` attaches
   the ingress policy (`--any-user` for another name). The role needs `USAGE` on the agent and its tools; a missing grant shows
   as `TOOL_NOT_ACCESSIBLE` in the chat. After a re-install, `bash scripts/role-grants.sh replay --host web-sdk` restores the
   grants saved at teardown ([Tear down](#12-tear-down)). Multi-tenant installs use one role per tenant instead
   ([Multi-tenant installs](#13-multi-tenant-installs)).

9. **Embed the chat.** Put your page's origin in `ALLOWED_EMBED_ORIGINS` (comma-separated bare https origins), then
   `set-edge-secrets.sh` and `deploy-edge.sh`. On the page:

   ```html
   <script src="https://<edge>/sdk.js"></script>
   <div id="agent" style="height: 640px"></div>
   <script>
     SnowflakeAgents.mount('#agent', {
       edgeUrl: 'https://<edge>',
       getToken: async () => (await fetch('/my-backend/snowflake-token')).json(),   // { token, expiresIn }
     })
   </script>
   ```

   Or `npm install @snowflake-agents/web-sdk` and use `mount()`, `<snowflake-agent-chat>` or `<SnowflakeAgentChat>`
   ([sdk-api.md](sdk-api.md)). Your backend endpoint signs, for the signed-in user only, an RS256 JWT with `iss`, `aud`,
   `sub` = the user's Snowflake `LOGIN_NAME`, `scp` = `session:role:AGENTS_WEBSDK_USER`, `iat` and `exp` (at most
   `WEB_SDK_JWT_MAX_TTL_S`, default 900 s). See [sdk-api.md](sdk-api.md#token-contract). Service modes need no `getToken`.

10. **Check the install.**

    ```bash
    bash apps/web-sdk/scripts/validate-env.sh --live
    CONN=<snow connection> bash apps/web-sdk/scripts/smoke-test.sh
    ```

    `--live` checks the Worker's secret names and probes the edge for drift between `.env` and what is deployed (auth mode,
    `ALLOWED_EMBED_ORIGINS`, `SPCS_BASE`, `SPCS_PAT`, the container's auth mode). It sends no credential. Then open your page and
    ask a question ([Verify](#10-verify)).

## 5. Updates

| Change | Run |
|---|---|
| Server code | `bash apps/web-sdk/scripts/deploy-spcs.sh` (builds, pushes, rolls the service onto the new digest, smoke-tests) |
| Edge or embed page code | `bash apps/web-sdk/scripts/deploy-edge.sh` |
| An edge key in `.env` (origins, JWT/OIDC settings, tenants) | `set-edge-secrets.sh`, then `deploy-edge.sh` |
| A container secret (agent, allow-list, tenants, PAT, key) | `fill-secrets.sh --apply --restart` |
| The SDK on your page | `sdk.js` follows the edge; npm users bump `@snowflake-agents/web-sdk` (see its `CHANGELOG.md`) |

The SDK and the embed page speak protocol v1. A minor protocol change is backward compatible; a new major is refused by both
sides with an `error` event, so deploy the edge before you bump a pinned npm SDK across a major.

**Spec changes.** `deploy-spcs.sh` changes only the image digest. To change env in `service_spec.yml` (the ceiling, feature flags,
resources) on a running service, edit the output of `DESCRIBE SERVICE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK` and apply it with
`ALTER SERVICE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK FROM SPECIFICATION $$ … $$` as SYSADMIN.

**Switching the auth mode.**

1. Set `WEB_SDK_AUTH_MODE` and the new mode's keys in `.env`; run `validate-env.sh`.
2. For `embedder-jwt` or `oidc`, create the integration ([step 7](#4-install-path-a)). For `pat`, mint a PAT for a dedicated user
   into `SNOWFLAKE_PAT`; for `keypair-service`, set `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE` and `WEB_SDK_ALLOW_KEYPAIR=1`.
3. `fill-secrets.sh --apply`.
4. Change `WEB_SDK_AUTH_MODE` in the running spec (see Spec changes); a keypair switch also needs the key secret mount, which
   `deploy-spcs.sh --create` renders, so it is simplest to drop and re-create the service.
5. `set-edge-secrets.sh` and `deploy-edge.sh`, then `validate-env.sh --live` (it reports a mode mismatch between edge and container).

## 6. Per-environment checklist

| Item | Dev (local stack) | Production |
|---|---|---|
| Auth mode | `local-pat` server + `pat` edge, or dev `embedder-jwt` | `embedder-jwt` or `oidc` |
| Embedding origins | any `http://localhost` (`WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1`) | your https origins only, never localhost |
| Signing key | `dev-keygen.sh`, gitignored `.keys/` | your backend's key, in your secret manager |
| Snowflake user | a dedicated test user | each signed-in user's own `LOGIN_NAME` |
| Network policy | the test user's, restricted | `AGENTS_WEBSDK_SVC` restricted; users' policies allow the NAT range |
| Action ceiling | `setFilter,custom:open-order` | only the kinds your page handles |
| Session secrets | generated per run | `set-edge-secrets.sh`, rotated with the edge |

## 7. Auth modes

| Mode | Who the user is in Snowflake | Edge route | Per-user history | Needs |
|---|---|---|---|---|
| `embedder-jwt` (default) | the token's `sub` (`LOGIN_NAME`), with the role in `scp` | `/session/jwt` | yes | your backend signs; External OAuth CUSTOM integration |
| `oidc` | the IdP token's mapped claim | `/session/oidc` | yes | an IdP whose access tokens Snowflake External OAuth accepts |
| `keypair-service` | one service user (`SNOWFLAKE_USER`) | `/session/service` | no | `WEB_SDK_ALLOW_KEYPAIR=1`; the key in `CONFIG` |
| `pat` | the `SNOWFLAKE_PAT` user | `/session/service` | no | a PAT for a dedicated user |
| `local-pat` | the `SNOWFLAKE_PAT` user | `/session/service` | no | dev only: refused in production or off loopback |

In the service modes (`pat`, `keypair-service`, `local-pat`) anyone who can reach the edge can use the service identity, not
only visitors of your page. `/session/service` checks only the `Origin` and `Sec-Fetch-Site` headers and a `parentOrigin` body
field. A browser page cannot forge those, but curl can, and the allowed origins are published in the `frame-ancestors` header of
`/embed/`. So a login on your page protects nothing: a script on the internet can mint a session and query the agent with the
service role's data access and your account's credits. Thread history is shared too: every caller is the same Snowflake user,
and the server does not scope `/api/threads` per visitor, so any caller can list, read and delete every visitor's conversations.

Use a service mode only for a closed pilot, with a role that sees only what anyone may see, and put the edge itself behind a
gate you control:

- Cloudflare Access (or another identity-aware proxy) on the Worker's routes;
- an IP allowlist (a Cloudflare WAF rule, or a firewall in front of the Node edge) limited to your network's egress; or
- the Node edge on a private network that only your users reach.

For anything else use `embedder-jwt` or `oidc`, where the token is the access control.

## 8. Network modes

`NETWORK_MODE` selects how the edge reaches SPCS:

| Mode | Edge to SPCS | Run |
|---|---|---|
| `public` (default) | the public ingress URL | `deploy-edge.sh` |
| `hybrid` | public for the browser, the Workers VPC binding for SPCS | `deploy-edge.sh --hybrid` (needs `SPCS_VPC_SERVICE_ID`) |
| `privatelink` | private ingress only, through the `SPCS_VPC` binding; fails closed without it | `deploy-edge.sh --privatelink` |

See [web-sdk-private-connectivity.md](web-sdk-private-connectivity.md). Two hops need network policies: the edge to SPCS (`AGENTS_WEBSDK_SVC`,
which authenticates the PAT) and the container to Snowflake as the user (each mapped user's policy must allow the SPCS NAT range).
Never widen a real person's policy to make a test pass; use a dedicated test user.

## 9. Write-back and admin ceiling

The agent proposes actions in a `web-action` fence. One runs only when both lists include its kind:

1. the admin ceiling `WEB_SDK_ACTION_CEILING` in the service spec (`navigate,openUrl,setFilter` shipped; empty means none), and
2. the `allowedActions` your page passes to `mount()` (default none).

Kinds are `navigate` (a relative path), `openUrl` (https only), `setFilter` (`field`, `op` `eq|in|range|clear`, `value`) and
`custom:<name>` (a payload up to 4 KB; list each name exactly, there is no wildcard). `navigate`, `setFilter` and custom kinds run
once, without a prompt, only in an answer that streamed in the current page session (at most three per answer). `openUrl` always
shows a Confirm button, and so does any action in a thread reopened from history, a forked branch, or past the three-per-answer
cap. An action in the model's reasoning text never runs. The SDK never acts by itself: it calls your `onAction`, whose `{ ok, message }` the chat shows. Validate the
payload in your handler as you would any user input. See [sdk-api.md](sdk-api.md#actions).

Page context (`setContext`) reaches the agent as untrusted data (at most depth 4, 50 keys, 8 KB) and needs
`WEB_SDK_ALLOW_PAGE_CONTEXT=true` in the spec (shipped on).

## 10. Verify

`smoke-test.sh` is read-only; `deploy-spcs.sh` runs it at the end. It first waits up to `SMOKE_WAIT_S` seconds (default 120) for
the edge to answer cleanly, then checks:

| Check | Expect |
|---|---|
| `/healthz` | 200 `ok`, CSP `frame-ancestors 'none'`, HSTS |
| `/session/info` | reports the auth mode |
| `/api/agents` without a session | 401 or 403 |
| `/api/*` with a foreign Origin | 403 |
| mint route, foreign Origin or unlisted parent | 403 |
| mint route, junk token | 400 or 401 |
| `/embed/` | CSP `frame-ancestors` lists your origins, no localhost, no wildcard |
| `/sdk.js` | 200, CORS `*` |
| `/api/token`, encoded traversal | 404 (or 400) |
| oversize body, junk Bearer | rejected |
| the service (only with `CONN=<snow connection>` or `SERVICE` set and `snow` on `PATH`) | `READY` |

`validate-env.sh --live` adds the drift probes (Worker secret names, mode, origins, `SPCS_BASE`, PAT, container mode). Its
`/api/config` probe expects 200, or 401 without a user session in `embedder-jwt` and `oidc`.

Then in a browser: open your page, check the chat loads with no console CSP error, ask a question, and open a second browser as
another user to confirm each sees only their own threads (JWT and OIDC modes).

To click through a deployed edge in a browser, host a page on an origin you control and add it to `ALLOWED_EMBED_ORIGINS`.
`examples/superstore-360/web-sdk/demo-worker/` is a ready-made, Access-gated Worker for that (see its section in the example README).

Offline checks (no Snowflake): `bash apps/web-sdk/scripts/tests/dry-run.sh`, `npm run e2e:web-sdk:pr`, and
`npm run deploy:dry-run -w packages/web-sdk-edge`.

## 11. Operations

- **Logs.** Container: `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK', 0, 'agents-websdk-app', 100);`.
  Edge: `npx wrangler tail agents-embed-web-sdk`.
- **PAT rotation.** `mint-svc-pat.sh -c <conn> --apply --replace` removes the old token and writes the new one to `SPCS_PAT`; then
  run `set-edge-secrets.sh` and `deploy-edge.sh` and check with `validate-env.sh --live`. Chats fail between the remove and the push,
  so do it in a quiet window. In `pat` mode rotate
  `SNOWFLAKE_PAT` the same way with `fill-secrets.sh --apply --restart`.
- **Signing-key rotation** (`embedder-jwt`). Add the new public key as `EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2` on the integration; publish
  both keys to the edge (a JWKS with both `kid`s in `WEB_SDK_JWT_JWKS_URL`, or the new PEM once the old one is retired); switch your
  backend to the new key; after `WEB_SDK_JWT_MAX_TTL_S` has passed, remove the old one from both.
- **Edge session secret.** Re-running `set-edge-secrets.sh` after clearing `EDGE_SESSION_SECRET` rotates it; every open chat signs in
  again silently through `getToken`.
- **Shared secret** (service modes). Clear `WEB_SDK_SHARED_SECRET`, run `set-edge-secrets.sh`, then `fill-secrets.sh --apply --restart`;
  chats fail between the two steps.
- **Users.** Grant or revoke `AGENTS_WEBSDK_USER` (or the tenant role). Revoking takes effect at the next Cortex call; to cut off a
  user immediately in `embedder-jwt` mode, also stop your backend signing for them.

## 12. Tear down

Check the account first (`snow connection test -c <conn>`). On your page, remove the SDK. Then the edge:

```bash
npx wrangler delete --name agents-embed-web-sdk            # add --env privatelink for that mode
```

Then the network policy: Snowflake refuses to drop a policy that a user still carries. The script unsets it from
`AGENTS_WEBSDK_SVC` and any other `AGENTS_WEBSDK_*` user (the demo or an e2e user), then drops it; a policy on any other user is
reported and left:

```bash
bash apps/web-sdk/scripts/teardown.sh --drop-ingress-policy -c <conn>              # plan
bash apps/web-sdk/scripts/teardown.sh down --yes --drop-ingress-policy -c <conn>
```

Save the end-user role's grants (the agent, its tools, the warehouse) so a re-install can restore them:

```bash
bash scripts/role-grants.sh save --host web-sdk --exclude-db AGENTS_WEBSDK_APP_DB -c <conn>
```

Then, as ACCOUNTADMIN:

```sql
DROP SERVICE IF EXISTS AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK;
DROP SECURITY INTEGRATION IF EXISTS AGENTS_WEBSDK_EXTOAUTH;
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS AGENTS_WEBSDK_EAI;
DROP USER IF EXISTS AGENTS_WEBSDK_SVC;
DROP COMPUTE POOL IF EXISTS AGENTS_WEBSDK_APP_POOL;
DROP DATABASE IF EXISTS AGENTS_WEBSDK_APP_DB;
DROP ROLE IF EXISTS AGENTS_WEBSDK_USER;
-- and each tenant role you created (§13)
```

After a re-install (§ 4 steps 1 to 5), `bash scripts/role-grants.sh replay --host web-sdk -c <conn>` grants the saved privileges
to the new `AGENTS_WEBSDK_USER`. Tenant roles are not saved: back them up with `--role <ROLE> --file <path>`.

Remove any e2e stacks first (`bash apps/web-sdk/scripts/teardown.sh <mode> plan`, then `down --yes`;
[Appendix B](#appendix-b-e2e)); that script never touches the names above. The [`web-sdk-teardown`](../../skills/web-sdk-teardown/SKILL.md) skill walks
through both.

## 13. Multi-tenant installs

One install can serve several customers (an ISV portal), each with its own role, agents and origins. Set `WEB_SDK_TENANTS`:

```json
{"acme":   {"role": "ACME_R",   "agents": ["ACME_DB.AGENTS.SALES"], "origins": ["https://acme.portal.example"]},
 "globex": {"role": "GLOBEX_R", "agents": ["GLOBEX_DB.AGENTS.OPS"], "origins": ["https://globex.portal.example"]}}
```

- Tenant names match `^[a-z0-9_-]{1,64}$`. Each tenant's `origins` must be in `ALLOWED_EMBED_ORIGINS` (`validate-env.sh` fails
  otherwise).
- Once tenants are set, every token must carry the tenant claim (`WEB_SDK_TENANT_CLAIM`, default `tenant`) and
  `scp = session:role:<that tenant's role>`. The edge refuses a token whose tenant is unknown, whose role differs or whose parent
  origin is not the tenant's (`403 Token is not valid for this tenant or origin`), and rechecks the origin on every call.
- The container narrows the agent list to the tenant's `agents`, on top of `AGENT_ALLOW_LIST`. A client cannot choose its tenant:
  the edge strips any client-sent `X-Agents-Tenant` and sets it from the verified session.
- Per tenant, in Snowflake:

  ```sql
  CREATE ROLE IF NOT EXISTS ACME_R;
  GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE ACME_R;
  -- USAGE on the tenant's database, schema, agent, warehouse and tools
  GRANT ROLE ACME_R TO USER <acme_user>;
  ```

- Put `WEB_SDK_TENANTS` in `.env`, then `set-edge-secrets.sh`, `deploy-edge.sh` and `fill-secrets.sh --apply --restart`.

The tenant boundary is the role. Your signing key can assert any tenant, so it is as sensitive as an admin credential: keep it in
a secret manager, sign only for the signed-in user's own tenant, and rotate it if it leaks.

## Appendix A. Security model

- **Credential custody.** After sign-in the frame holds an encrypted edge session (`X-Edge-Session`, a JWE sealed with
  `EDGE_SESSION_SECRET`), in memory. The service PAT stays on the edge; the user's token is sealed inside the session and
  forwarded only to SPCS. But in `embedder-jwt` and `oidc` the user's token also passes through your page's JavaScript and the
  frame on its way to the edge, and the edge forwards it unchanged, so Snowflake External OAuth accepts that same token directly.
  Script running on your page could take it and call Snowflake as the user until it expires: keep lifetimes short.
- **Origins.** Three origins are pinned: CSP `frame-ancestors` on `/embed/`; the mint routes accept only the edge's own origin
  with `Sec-Fetch-Site: same-origin`, and a parent origin in `ALLOWED_EMBED_ORIGINS`; the session is pinned to that parent origin
  and rechecked on every `/api/*` call. `ALLOWED_EMBED_ORIGINS` is https only, never `*` or `null`. These are CSRF and framing
  defences against other web pages. They are not an access control: a non-browser client can send any `Origin` and
  `Sec-Fetch-Site`, so in the service modes anyone who reaches the edge can mint a session (see section 7).
- **Tokens.** Required `iss`, `aud`, `sub`, `exp`, `iat`; lifetime at most `WEB_SDK_JWT_MAX_TTL_S` (hard maximum 3600 s); 30 s skew;
  at least 60 s left. An `origin` claim, when present, must equal the parent origin; `azp` is not checked, so put the origin
  binding in `origin`. `jti` is optional: when a token carries one, a second use is refused on a best-effort, per-instance cache;
  a token without `jti` can be minted into sessions any number of times until it expires. Give every token a `jti` and keep
  lifetimes short. Snowflake verifies the same token again through External OAuth.
- **Shared-identity modes.** `pat` and `keypair-service` are reachable by anyone who can reach the edge, and every caller shares one
  thread history. Gate the edge with Cloudflare Access, an IP allowlist or a private network (section 7).
- **Least privilege.** The PAT is role-restricted to `AGENTS_WEBSDK_USER`; `AGENTS_WEBSDK_SVC` has a restricted network policy;
  `ANY_ROLE_MODE` is disabled, so the role comes only from `scp`; tenants are separate roles.
- **Headers.** Client-sent `X-Agents-Session`, `X-Agents-Tenant` and `X-User-Access-Token` are stripped; `/api/token` is 404; bodies
  are size-capped; `/sdk.js` is the only CORS-open path and carries no credential.
- **The page is untrusted to the agent.** Page context is fenced as data, and actions are default-deny, auto-run once only in a
  live answer (never from history or reasoning text, and never `openUrl`), and run only through your handler.
- **Agent output is untrusted.** Remote markdown images are rendered as links, not loaded, and the edge's CSP sets
  `img-src 'self' data: blob:`, so an answer cannot exfiltrate data through an image URL.
- **The bridge.** Both sides pin the other's origin and window, the handshake uses a 128-bit nonce in the fragment, and an unknown
  protocol major is refused.
- **The signing key** can assert any user and tenant. Treat it as an admin secret.
- **Images** run as `node`, not root.

## Appendix B. e2e

| Suite | Runs | Needs |
|---|---|---|
| unit (`npm test -w packages/web-sdk*`) | every PR | nothing |
| Playwright `harness` (H1–H11, A1–A8) | every PR (`npm run e2e:web-sdk:pr`, which builds the harness first) | nothing live |
| Playwright `edge-local` (E1–E9) | every PR | the same builds |
| `scripts/tests/dry-run.sh` | every PR | nothing |
| live (`e2e/run-cycle.sh`) | manual / deploy cycle | a Snowflake account, Cloudflare and a running Docker daemon; **touches shared resources** |

See [`apps/web-sdk/e2e/README.md`](../../apps/web-sdk/e2e/README.md). A live stack (one per mode, or per run with `--run <id>`)
lives inside the shared install and owns only these objects:

| Resource | Name | Torn down by |
|---|---|---|
| Service | `AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK_E2E_<MODE>[_E2E_<ID>]` | `teardown.sh <mode> down --yes [--run <id>]` |
| Secrets schema | `AGENTS_WEBSDK_APP_DB.CONFIG_<MODE>[_E2E_<ID>]` | the same |
| Worker | `agents-embed-web-sdk-<mode>[-e2e-<id>]` | the same, unless `--keep-worker` |
| External OAuth integration | `AGENTS_WEBSDK_E2E_EXTOAUTH_<MODE>...` (account-wide) | the same |
| Keypair user | `AGENTS_WEBSDK_E2E_KEYPAIR[_<ID>]` | the same |

The database, pool, EAI, `AGENTS_WEBSDK_SVC`, `AGENTS_WEBSDK_USER`, the ingress policy, `AGENTS_WEBSDK_EXTOAUTH`, the agent and
the Worker `agents-embed-web-sdk` are shared and listed in `PROTECTED_NAMES` (`scripts/lib/e2e-names.sh`); no e2e script touches
them, except the ingress policy with `teardown.sh --drop-ingress-policy` (§ 12). Start with `plan`, which is read-only.

**Live `embedder-jwt` against an existing edge.** The live project plays the embedder: it serves a page on
`WEB_SDK_E2E_EMBED_ORIGIN` (default `https://embedder-e2e.example.com`, routed by Playwright, never resolved) and answers
`getToken` with an RS256 JWT it signs per call (`iss`, `aud`, `sub`, `scp=session:role:<role>`, 600 s, a new `jti`). Copy
`apps/web-sdk/.env.test.example` to `apps/web-sdk/.env.test` and set:

| Key | Value |
|---|---|
| `WEB_SDK_E2E_EDGE_URL` | The edge under test (a run overlay's `WEB_SDK_EDGE_URL` wins) |
| `WEB_SDK_E2E_JWT_PRIVATE_KEY_FILE` | The private key whose public half the edge and the integration trust; default `apps/web-sdk/.keys/dev-embedder.pem` (`dev-keygen.sh`) |
| `WEB_SDK_E2E_JWT_ISSUER`, `WEB_SDK_E2E_JWT_AUDIENCE` | The edge's `WEB_SDK_JWT_ISSUER` and `WEB_SDK_JWT_AUDIENCE` (an overlay's values win) |
| `WEB_SDK_E2E_SUBJECT` | The test user's Snowflake `LOGIN_NAME` |
| `WEB_SDK_E2E_ROLE` | `AGENTS_WEBSDK_USER` (or a tenant role) |
| `WEB_SDK_E2E_EMBED_ORIGIN` | Optional; must be in the edge's `ALLOWED_EMBED_ORIGINS` |

Use a dedicated test user: grant it the role, and give it a network policy that allows the SPCS NAT range
(`set-svc-network-policy.sh --user <test_user> --nat-cidr <cidr> --apply`, plus `--any-user` for a name outside `AGENTS_WEBSDK_*`).
The specs skip when `WEB_SDK_E2E_SUBJECT` or `WEB_SDK_E2E_ROLE` is empty. Run:

```bash
E2E_AUTH_MODE=embedder-jwt npx playwright test --config apps/web-sdk/e2e/playwright.config.ts --project=live
```

`.env.test` is loaded first, then `.env.e2e.<E2E_OVERLAY>` (default `E2E_AUTH_MODE`) if `run-cycle.sh` wrote one; neither
overrides a variable already set in the shell.

## Appendix C. Environment reference

`apps/web-sdk/.env` (from `.env.example`):

| Key | Group | Purpose |
|---|---|---|
| `SNOWFLAKE_ACCOUNT` | required | Account identifier (`orgname-account`) |
| `WEB_SDK_AUTH_MODE` | required | `embedder-jwt` (default), `oidc`, `keypair-service`, `pat` |
| `WEB_SDK_EDGE_URL` | required | The edge's https origin |
| `SPCS_BASE` | required | The service's public ingress URL (`deploy-spcs.sh --create` writes it) |
| `SPCS_PAT` | required | The edge's role-restricted PAT for `AGENTS_WEBSDK_SVC` |
| `ALLOWED_EMBED_ORIGINS` | required | Comma-separated https origins allowed to frame the chat |
| `WEB_SDK_JWT_ISSUER`, `_AUDIENCE` | embedder-jwt | Expected `iss` and `aud` |
| `WEB_SDK_JWT_PUBLIC_KEY` or `_JWKS_URL` | embedder-jwt | Verification key (PEM) or JWKS |
| `WEB_SDK_JWT_MAX_TTL_S` | embedder-jwt | Longest accepted lifetime (default 900, minimum 60, maximum 3600) |
| `WEB_SDK_OIDC_ISSUER`, `_AUDIENCE`, `_JWKS_URL` | oidc | IdP issuer, audience, optional JWKS override |
| `WEB_SDK_TENANTS`, `WEB_SDK_TENANT_CLAIM` | tenancy | Tenants JSON ([§13](#13-multi-tenant-installs)); claim name (default `tenant`) |
| `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST` | container | Default agent and the agents users may pick |
| `SNOWFLAKE_PAT` | container | `pat` mode only |
| `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE` | container | `keypair-service` only |
| `WEB_SDK_ACTION_CEILING` | optional | Rendered into the spec on `--create` |
| `NETWORK_MODE`, `SPCS_VPC_SERVICE_ID` | optional | [Network modes](#8-network-modes) |
| `EDGE_WORKER_NAME` | optional | Default `agents-embed-web-sdk` |
| `EDGE_SESSION_SECRET`, `WEB_SDK_SHARED_SECRET` | auto | Generated by `set-edge-secrets.sh` if empty |

`.env.example` ends with two commented sections: Local development (`local-pat`, `ALLOW_INSECURE_AUTH_MODE=1`,
`WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1`) and Self-hosted Node edge (`PORT`, `PUBLIC_ORIGIN`, `TRUSTED_PROXY_HOPS`,
`WEB_SDK_EDGE_STATIC_DIR` plus the edge keys above). Live e2e keys (`WEB_SDK_E2E_*`) are in `.env.test.example`.

Container settings (`service_spec.yml`):

| Env | Shipped | Purpose |
|---|---|---|
| `WEB_SDK_AUTH_MODE` | `embedder-jwt` | Must match the edge |
| `WEB_SDK_ACTION_CEILING` | `navigate,openUrl,setFilter` | Admin ceiling for write-back |
| `WEB_SDK_ALLOW_PAGE_CONTEXT` | `"true"` | `false` drops page context |
| `WEB_SDK_ALLOW_KEYPAIR` | unset | Required for `keypair-service` |
| `ALLOWED_ORIGIN` | the `ALLOWED_ORIGINS` secret | The edge origin |
| `FF_FILE_UPLOAD`, `FF_SKILLS`, `FF_DEEP_RESEARCH`, `FF_WEB_SEARCH`, `FF_RICH_COMPOSER` | `"true"` | Chat features |
| `FF_NATIVE_STREAM_FLAGS` | `"false"` | |
