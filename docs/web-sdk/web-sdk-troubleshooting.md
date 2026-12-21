# Web SDK troubleshooting

Failures you can hit while installing or using the Snowflake Agents web SDK (Unofficial). Install steps are in
[web-sdk-install.md](web-sdk-install.md); the SDK surface is in [sdk-api.md](sdk-api.md). The Worker is `agents-embed-web-sdk` (or
`EDGE_WORKER_NAME`); run Wrangler from `packages/web-sdk-edge`.

Sign-in errors in the chat panel name the failing step and, when there is one, the HTTP status (for example *(HTTP 403)*).
The same text reaches the embedding page as an `authError` event (`snowflake-agent:authError` on the element). Match the
text below to the entry.

## How the edge gates requests

- The embedding page loads `<edge>/sdk.js` (or the npm package) and calls `mount()`. The SDK frames
  `<edge>/embed/?po=<page origin>#n=<nonce>`. The edge sends `Content-Security-Policy: frame-ancestors <ALLOWED_EMBED_ORIGINS>`
  on `/embed/`, so the browser refuses the frame on any other page.
- The SPA in the frame says `hello{nonce}` to the parent origin only. The SDK answers only a hello from its own iframe, from the
  edge origin, with the matching nonce. Requests over the bridge time out after 15 s.
- `/session/jwt` (`embedder-jwt`), `/session/oidc` (`oidc`) and `/session/service` (`pat`, `keypair-service`) need the
  edge's own `Origin` plus `Sec-Fetch-Site: same-origin`, a `parentOrigin` listed in `ALLOWED_EMBED_ORIGINS`, and a body under
  8 KB. They answer 409 when the edge runs another auth mode, and mint an encrypted edge session held in memory (no cookies).
- `/api/*` needs a valid `X-Edge-Session` from the edge origin (except `GET /api/config`); the edge then attaches `SPCS_PAT`,
  and in user-token modes forwards the user's token. `/api/token` always answers 404.

## How to read this section

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails.
- [2. After install](#2-after-install-errors-in-the-embed): the embed loads, but framing, sign-in, a chat or an action fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, **Cause**, **Fix**, and **Verify** where a
check exists. Most install errors are a wrong value in `apps/web-sdk/.env`: fix it and re-run the same script. After any
`set-edge-secrets.sh`, run `deploy-edge.sh`.

> **Redact before you screenshot.** Never capture `SPCS_PAT`, `WEB_SDK_SHARED_SECRET`, `EDGE_SESSION_SECRET`, an embedder or
> IdP token, a private key, or a HAR dump. Blur the Snowflake account and your portal's internal hostnames.

## 1. During install: script and deploy errors

<a id="w1"></a>
### W1. `docker not found on PATH`, `snow (Snowflake CLI) not found on PATH` or `openssl not found on PATH`

**Symptom.** A script stops before doing anything.

**Cause.** `deploy-spcs.sh` needs Docker (with the daemon running) and `snow`; `dev-keygen.sh` and `fill-secrets.sh` need
`openssl`; `set-svc-network-policy.sh` needs `curl` and `python3`.

**Fix.** Install the tool, start Docker Desktop, and check `snow connection test -c <conn>`. Re-run the script.

<a id="w2"></a>
### W2. `validate-env.sh failed`

**Symptom.** `deploy-spcs.sh` or `deploy-edge.sh` stops after printing `FAIL` lines.

**Cause.** `validate-env.sh` runs first and found a wrong value. Common ones:
- `WEB_SDK_AUTH_MODE=... (expected embedder-jwt|oidc|pat|keypair-service|local-pat)`
- `ALLOWED_EMBED_ORIGINS entry '...' must be a bare https origin (never * or null)`, or `must not list the edge itself`
- `embedder-jwt needs WEB_SDK_JWT_PUBLIC_KEY or WEB_SDK_JWT_JWKS_URL`
- `WEB_SDK_JWT_MAX_TTL_S must be 60..3600`
- `WEB_SDK_ACTION_CEILING kind '...' (expected navigate, openUrl, setFilter or custom:<name>)`
- `WEB_SDK_TENANTS needs embedder-jwt or oidc (service modes have no tenant claim)`, or a tenant whose `origins` are not in
  `ALLOWED_EMBED_ORIGINS`

**Fix.** Correct `.env` and re-run.

**Verify.** `bash apps/web-sdk/scripts/validate-env.sh` prints `ok`.

<a id="w3"></a>
### W3. `already exists. Drop --create` or `does not exist. First deploy: deploy-spcs.sh --create`

**Symptom.** `deploy-spcs.sh` stops before building.

**Cause.** `--create` refuses an existing service, and a plain run refuses a missing one. The script never replaces a service
you did not ask it to.

**Fix.** First install: `fill-secrets.sh --apply`, then `deploy-spcs.sh --create`. Every later deploy: `deploy-spcs.sh` without
`--create`. To start over, remove the service by hand ([install.md §12](web-sdk-install.md#12-tear-down)).

<a id="w4"></a>
### W4. `service did not reach READY within ...s` or the container restarts

**Symptom.** `deploy-spcs.sh` waits, then stops; `SYSTEM$GET_SERVICE_STATUS` shows `PENDING` or `FAILED`.

**Cause.** Usually a missing secret or a config refusal at boot: the server exits on a bad `WEB_SDK_AUTH_MODE`, a short
`WEB_SDK_SHARED_SECRET`, `keypair-service` without `WEB_SDK_ALLOW_KEYPAIR=1`, or `local-pat` outside loopback. A cold compute
pool can also take longer than the timeout.

**Fix.** Read the container log ([§3](#3-diagnostics-not-errors)); the first line names the refused value. Fix the secret with
`fill-secrets.sh --apply --restart`, or the spec value with `deploy-spcs.sh`. If the pool was idle, wait and re-run.

**Verify.** `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK');` shows `READY`.

<a id="w5"></a>
### W5. `fill-secrets.sh` stops on a value

**Symptom.** One of:
- `SNOWFLAKE_PRIVATE_KEY is encrypted; the server needs an unencrypted PKCS#8 key`
- `SNOWFLAKE_PRIVATE_KEY is not a PEM private key`
- `<mode> needs WEB_SDK_SHARED_SECRET of at least 32 characters (openssl rand -base64 48)`
- `pat mode needs SNOWFLAKE_PAT`, `keypair-service needs SNOWFLAKE_USER` or `... needs SNOWFLAKE_PRIVATE_KEY_FILE`
- `AGENT_ALLOW_LIST must be a JSON array`
- `<KEY> contains $$, which cannot be written as a secret literal`
- `writing secrets failed (values are not printed; check the role and object names)`

**Cause.** The value in `.env` is missing or in the wrong form. The script prints no secret values.

**Fix.** For an encrypted key: `openssl pkcs8 -topk8 -nocrypt -in key.p8 -out key-plain.p8` and point `SNOWFLAKE_PRIVATE_KEY_FILE`
at the copy (keep it `chmod 600`). For the shared secret: `openssl rand -base64 48`. For `$$`, generate a new value. For a write
failure, check that the deploy role owns `AGENTS_WEBSDK_APP_DB.CONFIG`. Re-run with `--apply`.

<a id="w6"></a>
### W6. The edge refuses to boot

**Symptom.** `deploy-edge.sh` succeeds but every request returns `Edge misconfigured` (500), `wrangler tail` shows
`Edge misconfigured: <reason>`, or the Node edge exits with one of:
- `EDGE_SESSION_SECRET must be at least 32 characters`
- `ALLOWED_EMBED_ORIGINS must list at least one https parent origin`
- `WEB_SDK_AUTH_MODE must be embedder-jwt, oidc, pat, keypair-service or local-pat`
- `WEB_SDK_SHARED_SECRET must be set and at least 32 characters for pat and keypair-service.`
- `WEB_SDK_AUTH_MODE "keypair-service" requires WEB_SDK_ALLOW_KEYPAIR=1 (admin opt-in).`
- `WEB_SDK_TENANTS needs a per-user mode (embedder-jwt or oidc); service modes have no tenant claim.`
- `WEB_SDK_TENANTS must be JSON ...`, `WEB_SDK_TENANTS is empty` or `WEB_SDK_TENANT_CLAIM is not a valid claim name.`

**Cause.** The edge validates its config at start and refuses an unsafe one rather than serving with it.

**Fix.** Correct `.env`, then `set-edge-secrets.sh` (same network flag) and `deploy-edge.sh`. For the Node edge, fix the
container env and restart it. `set-edge-secrets.sh` generates `EDGE_SESSION_SECRET` when it is absent.

**Verify.** `curl -sS <edge>/healthz` answers 200 and `curl -sS <edge>/session/info` names your mode.

<a id="w7"></a>
### W7. `Worker "agents-embed-web-sdk" was not found on this Cloudflare account (or wrangler is not logged in).`

**Symptom.** `set-edge-secrets.sh` or `deploy-edge.sh` stops on the first run.

**Cause.** The scripts never create a Worker unless asked, or `wrangler` is logged in to another account.

**Fix.** Check `npx wrangler whoami`. First install: `set-edge-secrets.sh --create`, then `deploy-edge.sh --create`. If the
Worker has another name, set `EDGE_WORKER_NAME`.

<a id="w8"></a>
### W8. `SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=...`

**Symptom.** `deploy-edge.sh --hybrid` or `--privatelink` stops, or `validate-env.sh` reports
`SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=...`.

**Cause.** Private modes reach the ingress through the `SPCS_VPC` Workers VPC binding, which needs the service id.

**Fix.** Set the id in `.env`, never in `wrangler.jsonc`. See [web-sdk-private-connectivity.md](web-sdk-private-connectivity.md).

<a id="w9"></a>
### W9. `could not fetch https://www.cloudflare.com/ips-v4` or `Cloudflare IP list is empty`

**Symptom.** `set-svc-network-policy.sh` stops while building the ingress allow list.

**Cause.** The script builds the PAT user's policy from Cloudflare's published ranges and fails closed if it cannot read them.

**Fix.** Check outbound HTTPS from your machine (proxy, VPN) and re-run. For a Node edge, pass the edge's egress address instead.

<a id="w10"></a>
### W10. `... exists; pass --force to replace it (tokens signed with the old key stop verifying)`

**Symptom.** `dev-keygen.sh` refuses to run.

**Cause.** `apps/web-sdk/.keys/dev-embedder.pem` already exists. Replacing it invalidates every token signed with it, and the
External OAuth integration still holds the old public key.

**Fix.** Keep the key, or pass `--force`, then update the integration's key with
`create-oauth-integration.sh --update --apply` (ask the account owner first). Then `set-edge-secrets.sh` and `deploy-edge.sh`.

<a id="w11"></a>
### W11. `down removes live resources; review plan, then re-run with --yes` or `teardown incomplete`

**Symptom.** `teardown.sh` stops, or reports objects that still exist.

**Cause.** `down` needs `--yes` after you have read `plan`. An incomplete teardown means a step failed (often a missing
privilege or a service that is still suspending).

**Fix.** Run `teardown.sh <mode> plan`, check the list, then `down --yes`. Steps are idempotent; re-run after fixing the failing
one. `plan --verify` exits 1 while any object still exists. `teardown.sh` removes e2e stacks only; it refuses the shared
install's names (remove that by hand, [install.md §12](web-sdk-install.md#12-tear-down)).

## 2. After install: errors in the embed

<a id="w12"></a>
### W12. Blank frame, `refused to connect`, or `The agent chat did not load. Check edgeUrl and the edge ALLOWED_EMBED_ORIGINS.`

**Symptom.** The iframe is empty or shows the browser's refused-to-connect page. `handle.ready` rejects and an `error` event
fires with the text above after 15 s (`handshakeTimeoutMs`). The console shows
`Refused to frame '<edge>' because an ancestor violates ... frame-ancestors`.

**Cause.** One of:
- the page origin is not in `ALLOWED_EMBED_ORIGINS`, so the browser blocks the frame (CSP `frame-ancestors`)
- `edgeUrl` is wrong, or the edge is down
- the page's own CSP blocks the edge (`frame-src`, `script-src` for `/sdk.js`)
- the embed SPA was not built into the edge assets (`/embed/` answers `500 Embed page not built`)

**Fix.** Add the exact origin (scheme, host, port; no path) to `ALLOWED_EMBED_ORIGINS`, then `set-edge-secrets.sh` and
`deploy-edge.sh`. On the page, allow the edge in `frame-src` and, if you load `/sdk.js`, in `script-src`. If `/embed/` is a
500, re-run `deploy-edge.sh` without `--no-build`.

**Verify.** `curl -sI <edge>/embed/ | grep -i content-security-policy` lists your origin; `smoke-test.sh` passes.

<a id="w13"></a>
### W13. `The agent service refused this page (HTTP 403).`

**Symptom.** The frame loads, then sign-in fails with this text, telling you to add the origin to `ALLOWED_EMBED_ORIGINS`.

**Cause.** The mint route answered 403:
- `Forbidden parent origin`: the page origin the SPA reported is not in `ALLOWED_EMBED_ORIGINS`, or (with `WEB_SDK_TENANTS`) not
  in that tenant's `origins`. This happens when the frame was allowed by an older CSP, or the Worker's list drifted from `.env`.
- `Forbidden origin`: the mint did not come from the edge's own origin with `Sec-Fetch-Site: same-origin`. A proxy or CDN in
  front of the edge that rewrites `Origin`, or a `PUBLIC_ORIGIN` on the Node edge that is not the address users load.

**Fix.** For a parent origin, add it and push the secrets ([W24](#w24)). For `Forbidden origin`, set the Node edge's
`PUBLIC_ORIGIN` to the URL users load (`https://agents.example.com`), or remove the rewrite.

**Verify.** `validate-env.sh --live` reports `edge /session/... admits ALLOWED_EMBED_ORIGINS entry ...`.

<a id="w14"></a>
### W14. `The agent service did not accept your sign-in token (HTTP 401).`

**Symptom.** Sign-in fails with this text. The `session/jwt` or `session/oidc` response body has one of `Invalid token`,
`Token expires too soon` or `Token already used`.

**Cause.**
- `Invalid token`: bad signature (wrong key, or `WEB_SDK_JWT_PUBLIC_KEY` from another pair), `iss` or `aud` mismatch, an
  algorithm other than RS256 or ES256, a missing `sub`, `exp` or `iat`, an `iat` in the future (clock skew above 30 s), a
  lifetime (`exp - iat`) above `WEB_SDK_JWT_MAX_TTL_S` (default 900), or an `origin` claim that is not the page origin.
- `Token expires too soon`: under 60 s left. The page cached a token too long.
- `Token already used`: the same `jti` was presented twice to one edge instance (a page that reuses a token on reload).

**Fix.** Sign a fresh token per `getToken` call, with `iat` now, `exp` 5 to 15 minutes ahead, a new `jti`, and the exact
`WEB_SDK_JWT_ISSUER` and `WEB_SDK_JWT_AUDIENCE` ([token contract](sdk-api.md#token-contract)). Check the server clock (NTP). After
a key rotation, push the new public key or JWKS URL. In `oidc`, the token must be an access token for `WEB_SDK_OIDC_AUDIENCE`,
not an ID token.

**Verify.** Decode the token header and claims (never paste it into a website) and compare with `.env`; reload the page.

<a id="w15"></a>
### W15. Sign-in works, but every chat fails with `Your session has expired. Please refresh the page and sign in again.`

**Symptom.** The edge minted a session, but `/api/*` answers 401 or 403.

**Cause.** One of:
- Snowflake rejected the forwarded user token (`390303` invalid, `390318` expired in the container log). The External OAuth
  integration `AGENTS_WEBSDK_EXTOAUTH` has another issuer, audience or key, the `sub` matches no `LOGIN_NAME`, or the `scp`
  role is not granted to the user. `EXTERNAL_OAUTH_ANY_ROLE_MODE` is off, so the role must be named in `scp`.
- `EDGE_SESSION_SECRET` was rotated, which ends every session.
- SPCS refused the edge's `SPCS_PAT` (expired, revoked, or minted without `ROLE_RESTRICTION = 'AGENTS_WEBSDK_USER'`).

**Fix.** Compare `DESC SECURITY INTEGRATION AGENTS_WEBSDK_EXTOAUTH` with `WEB_SDK_JWT_ISSUER`, `WEB_SDK_JWT_AUDIENCE` and the key;
`EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM` must be `sub` and `EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE` `LOGIN_NAME`. Grant
the role to the user. For a PAT problem, mint a new PAT for `AGENTS_WEBSDK_SVC` with the role restriction, set `SPCS_PAT` (never
print it), then `set-edge-secrets.sh` and `deploy-edge.sh`.

**Verify.** `validate-env.sh --live` reports `edge reaches the container` (`/api/config 200`, or `401 without a user session` in
`embedder-jwt` and `oidc`, where the container sees no user token); the container log has no 390303. An SPCS refusal of the PAT
is a 401 whose body has `"responseType":"ERROR_UNAUTHORIZED"`, and the script reports it as `SPCS ingress refused the edge`.

<a id="w16"></a>
### W16. `The agent service is not set up for this sign-in method (HTTP 409).`

**Symptom.** Sign-in fails with this text, or `validate-env.sh --live` reports `edge is not in <mode> mode` or
`container auth mode differs from .env`.

**Cause.** The page, edge and container disagree. The SPA reads the edge's mode from `/session/info` and calls the matching
route; a 409 means the route does not match the edge's `WEB_SDK_AUTH_MODE`. A container in another mode refuses the forwarded
credential.

**Fix.** Pick one mode in `.env`. Push the edge (`set-edge-secrets.sh`, `deploy-edge.sh`) and the container (the live-spec
steps in [install.md §5](web-sdk-install.md#5-updates), or recreate the service). In a user-token mode, also pass `getToken`.

**Verify.** `validate-env.sh --live` reports `edge WEB_SDK_AUTH_MODE=<mode>` (from `/session/info`) and no `auth mode differs` line.

<a id="w17"></a>
### W17. `The agent service is unavailable (HTTP 5xx).`

**Symptom.** Sign-in or a chat fails with this text.

**Cause.** By status:
- 500 `Proxy misconfigured: missing EDGE_SESSION_SECRET`, `Proxy misconfigured: missing SPCS_BASE` or `SPCS_PAT`,
  `Proxy misconfigured: WEB_SDK_AUTH_MODE` or `Proxy misconfigured: token verification` (no key source, or both
  `WEB_SDK_JWT_PUBLIC_KEY` and `WEB_SDK_JWT_JWKS_URL`, or a bad `WEB_SDK_JWT_MAX_TTL_S`). `Edge misconfigured`: [W6](#w6) or
  [W29](#w29).
- 503 `Token keys unavailable`: the edge could not fetch `WEB_SDK_JWT_JWKS_URL` or the OIDC discovery document within 5 s. It
  retries after 30 s and caches keys for 10 minutes.
- 502 to 530: the edge cannot reach SPCS. `SPCS_BASE` is stale (the service was dropped and recreated, so its ingress host
  changed), or the service is suspended. Cloudflare 1016 (origin DNS error) is the same cause.

**Fix.** Run `validate-env.sh --live`; it names the missing secret or the failing hop. For `SPCS_BASE`, run
`SHOW ENDPOINTS IN SERVICE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK;`, set `SPCS_BASE=https://<ingress_url>`, push and deploy
(`deploy-spcs.sh --create --update-env` writes it when it recreates the service).
For a JWKS outage, check that the URL is public https and answers within 5 s.

**Verify.** `validate-env.sh --live` has no `FAIL` lines.

<a id="w18"></a>
### W18. `This token is not valid for a configured tenant.` or `Token is not valid for this tenant or origin` (HTTP 403)

**Symptom.** With `WEB_SDK_TENANTS` set, one tenant's users cannot sign in, or a tenant works from one portal and not another.

**Cause.** The token's tenant claim (`WEB_SDK_TENANT_CLAIM`, default `tenant`) is missing or names no tenant; its `scp` (or
`scope`) does not include `session:role:<tenant role>`; or the page origin is not in that tenant's `origins`. Tenant origins are
rechecked on every call, so editing them ends that tenant's sessions from removed origins.

**Fix.** Sign the token with the tenant name and its role scope ([token contract](sdk-api.md#token-contract)). Add the portal
origin to the tenant's `origins` and to `ALLOWED_EMBED_ORIGINS`, then push the secrets.

**Verify.** `validate-env.sh` shows each tenant with its role and origins and no `FAIL` lines.

<a id="w19"></a>
### W19. Chat sends but no answer; `390422` or `network_policy_blocked` in the service log

**Symptom.** Sign-in works, the agent list may load, but a question fails or never answers.

**Cause.** The container calls Snowflake from the compute pool's public NAT, not from Cloudflare. In `embedder-jwt` and `oidc` it
calls as the mapped user; in `pat` and `keypair-service` as the service identity. That user's network policy does not allow the
NAT range, which is region-specific ([SPCS NAT egress](../spcs-nat.md)).

**Fix.** For a dedicated user (the PAT user `AGENTS_WEBSDK_SVC`, or a test user you mapped), run
`set-svc-network-policy.sh --user <NAME>` to preview and add `--apply` to write it (`--any-user` for a name outside
`AGENTS_WEBSDK_*`). The preview lists IPs refused in `LOGIN_HISTORY` or the service log as candidates; add one with `--nat-cidr <cidr>` once you know it is the pool NAT (or all with `--allow-observed`).
The script never touches account-level policies. Do not widen a real person's policy: ask
the Snowflake admin to add the NAT /24 to the policy that covers your users.

**Verify.** Ask the question again; the log has no 390422.

<a id="w20"></a>
### W20. `You do not have access to that resource.` or `TOOL_NOT_ACCESSIBLE`

**Symptom.** A chat fails with this text, or the answer carries a tool warning.

**Cause.** The role the call runs as cannot use the agent or a tool. In user-token modes that is the `scp` role (the tenant's
role with `WEB_SDK_TENANTS`); in service modes, the service user's default role.

**Fix.** Grant the role USAGE on the agent and on each tool's semantic view, warehouse, search service or MCP connector.

<a id="w21"></a>
### W21. Agent list is empty or the wrong agent opens

**Symptom.** `No agents found.`, or the chat opens an agent you did not expect.

**Cause.** `DEFAULT_AGENT_FQN` or `AGENT_ALLOW_LIST` is wrong, a tenant's `agents` list excludes it, or the role has no USAGE.
The `agent` mount option (or attribute) overrides the default, but only within the allow list.

**Fix.** Correct the values (`fill-secrets.sh --apply --restart` for the container; push the edge for `WEB_SDK_TENANTS`), and
check the `agent` value the page passes.

<a id="w22"></a>
### W22. `This page did not configure sign-in for the agent.`, `This page could not get a sign-in token: ...` or `The page did not answer the sign-in request.`

**Symptom.** The embed shows one of these instead of the chat. The SDK also emits `authError`.

**Cause.** The edge is in `embedder-jwt` or `oidc`, so the embed asks the page for a token over the bridge:
- `did not configure sign-in`: no `getToken` (React, `mount()`) or `tokenProvider` (the element) was passed.
- `could not get a sign-in token: <reason>`: `getToken` threw, or returned no `{ token }` (`getToken returned no token`).
  The reason is your function's error message, for example a 401 from your own token endpoint because the user's portal
  session ended.
- `did not answer`: no reply within 15 s. `getToken` hangs, or the page navigated or was destroyed.

**Fix.** Pass a `getToken` that resolves to `{ token }` within a few seconds and signs a fresh token per call. On the element,
set the property in script (`el.tokenProvider = ...`); there is no attribute, by design. Handle your own session expiry by
sending the user to sign in to your portal.

<a id="w23"></a>
### W23. An action chip says `Not applied: ...`, or no action chip appears

**Symptom.** The agent proposes a change and the chip refuses it, or the answer shows a `web-action` block with no chip.

**Cause.** Write-back is default-deny: a kind runs only if the server ceiling `WEB_SDK_ACTION_CEILING` and the page's
`allowedActions` both include it ([install.md §9](web-sdk-install.md#9-write-back-and-admin-ceiling)).

| Message | Cause |
|---|---|
| `Write-back is disabled by the admin ceiling.` | `WEB_SDK_ACTION_CEILING` is empty (the default) |
| `Action "<kind>" is not allowed.` | The kind is not in both lists. Custom kinds must be listed by exact name, `custom:open-order` |
| `Not applied: this page does not allow <kind>.` | The SDK's own check of `allowedActions` |
| `Not applied: this page has no action handler.` | No `onAction` (or `actionHandler` on the element) |
| `Not applied: unknown action.` | A malformed action reached the SDK |
| `Already applied.` | The same message's action ran once already; actions never re-run |
| `navigate needs a relative path ...`, `Only https links can be opened.`, `setFilter needs a field name.`, `op must be one of ...`, `payload is larger than 4096 bytes.` | The fence failed validation; the agent's instructions produce a bad action |
| Your handler's `message` | Your `onAction` returned `{ ok: false, message }` |

**Fix.** Add the kind to both lists (`fill-secrets.sh --apply --restart` for the ceiling), and return `{ ok, message }` from
`onAction`. For validation errors, tighten the agent's instructions to the [action shapes](sdk-api.md#actions).

<a id="w24"></a>
### W24. The edge behaves differently from `.env`

**Symptom.** You changed `ALLOWED_EMBED_ORIGINS`, `WEB_SDK_TENANTS`, the JWT settings or the mode, and nothing changed; or
`validate-env.sh --live` reports `edge rejects <origin>`, `edge auth mode differs from .env` or
`Worker ... has no secret <key>`.

**Cause.** Worker secrets are copied from `.env` only by `set-edge-secrets.sh`. The Node edge reads its own env file at start.

**Fix.** `bash apps/web-sdk/scripts/set-edge-secrets.sh --<public|hybrid|privatelink>`, then `deploy-edge.sh` with the same
network flag. On the Node edge, edit its env and restart the container.

**Verify.** `validate-env.sh --live` has no `FAIL` lines.

<a id="w25"></a>
### W25. `mount()`, `setContext()` or the element throws

**Symptom.** An exception in the page console, starting `snowflake-agents:`.

| Message | Fix |
|---|---|
| `no element matches <selector>` | Mount after the container exists |
| `edgeUrl must be an https origin (http only for localhost)` | Pass the edge origin, for example `https://agents.example.com` |
| `unknown theme <x>` | Use `light`, `dark` or `auto` |
| `context must be a plain object` | Pass an object literal, not a class instance, array or `Map` |
| `context is nested deeper than 4 levels`, `context has more than 50 keys`, `context is larger than 8192 bytes` | Send a summary: the selected filters and visible totals, not the rows |
| `context numbers must be finite`, `context values must be JSON (got <type>)` | Drop `NaN`, functions, dates (send ISO strings) and `undefined` |
| `The embed was destroyed.` | `ready` was pending when `destroy()` ran; harmless on unmount |

Context is rejected, never truncated, so the page learns it was too big. If `WEB_SDK_ALLOW_PAGE_CONTEXT=false` on the server,
the embed ignores context entirely.

<a id="w26"></a>
### W26. Works in Chrome and Safari, fails in Firefox

**Symptom.** Firefox shows [W13](#w13) `Forbidden parent origin` where other browsers work.

**Cause.** Firefox has no `location.ancestorOrigins`, so the embed takes the parent origin from the `po` query parameter the SDK
sets. A page that builds the iframe URL itself, or strips the query, sends none.

**Fix.** Always create the frame with the SDK (`mount`, the element or React). The CSP `frame-ancestors`, the nonce handshake and
the mint check still apply in Firefox.

<a id="w27"></a>
### W27. The microphone button is missing or dictation fails

**Cause.** The frame gets `allow="microphone"` only when the page opts in, and the page itself must be allowed to use the
microphone (`Permissions-Policy`).

**Fix.** Pass `allowMicrophone: true` (or the `allow-microphone` attribute) and allow `microphone` for the edge origin in your
page's `Permissions-Policy`.

<a id="w28"></a>
### W28. The old UI or old `/sdk.js` after a redeploy

**Cause.** The browser or a CDN in front of your page cached the previous assets. `/embed/` is served `no-cache`, its hashed
assets are immutable, and `/sdk.js` is cached for 5 minutes.

**Fix.** Hard reload. If you self-host the SDK from npm, bump the package and rebuild your page. Check that
`deploy-edge.sh` ran without `--no-build` after a source change.

<a id="w29"></a>
### W29. `Edge misconfigured` (500) on every route in privatelink

**Cause.** The Worker was deployed with `--privatelink` but the `SPCS_VPC` binding is missing, so it fails closed; or
`SPCS_BASE` is the public ingress host. See [WSPL3](web-sdk-private-connectivity.md#wspl3).

**Fix.** Follow [web-sdk-private-connectivity.md](web-sdk-private-connectivity.md).

<a id="w30"></a>
### W30. `Access denied. Insufficient privileges to use <endpoint>` in the chat, then `Your session has expired`

**Symptom.** The embed loads and signs in, but the first `/api/*` call fails. `smoke-test.sh` passes, because its `/api`
checks only test the edge's own refusals. `validate-env.sh --live` reports `SPCS ingress refused the edge (/api/config 401)`.

**Cause.** The SPCS ingress refuses `SPCS_PAT`. The PAT is restricted to `AGENTS_WEBSDK_USER`, and that role lacks the
service's endpoint role. A service created by hand, or recreated outside `deploy-spcs.sh --create`, has no such grant.

**Fix.** As the service owner:

```sql
GRANT SERVICE ROLE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_WEBSDK_USER;
```

**Verify.** `SHOW GRANTS TO ROLE AGENTS_WEBSDK_USER` lists `…AGENTS_WEBSDK.ALL_ENDPOINTS_USAGE`; ask the agent a question.

## 3. Diagnostics (not errors)

### Tools

| Tool | Answers |
|---|---|
| `bash apps/web-sdk/scripts/validate-env.sh` | Is `.env` complete and consistent for the mode (offline)? |
| `bash apps/web-sdk/scripts/validate-env.sh --live` | Do the Worker secrets, edge mode, origins, container mode and the SPCS hop match `.env`? |
| `CONN=<conn> bash apps/web-sdk/scripts/smoke-test.sh` | Is the deployed stack up: `/healthz`, framing CSP, `/sdk.js`, mint admission, service READY (only with `CONN` or `SERVICE`)? |
| `curl -sS <edge>/session/info` | The edge's mode and `perUserHistory`, for example `{"mode":"embedder-jwt","perUserHistory":true}` |
| `/api/config` in the signed-in page's network tab | The container's public config: `authMode`, `allowWriteback`, `writebackKinds`, `allowPageContext` (a bare `curl` without `Origin` and `Sec-Fetch-Site` headers is refused 403; this is a CSRF check, not an access control, since curl can send both) |
| `curl -sI <edge>/embed/` | The `Content-Security-Policy` `frame-ancestors` list the browser enforces |

### Browser DevTools

In the Network panel, filter on the edge host and look at the `/session/*` call made after the frame loads:

| Status | Meaning | Entry |
|---|---|---|
| 200 | Session minted; the chat should load | |
| 401 | Token rejected | [W14](#w14) |
| 403 | Origin not allowed, or tenant mismatch | [W13](#w13), [W18](#w18) |
| 409 | Route does not match the edge mode | [W16](#w16) |
| 413 | Body above 8 KB (an oversized token) | Sign a smaller token |
| 500 / 503 | Edge configuration, or JWKS unreachable | [W17](#w17) |

The page console shows SDK exceptions ([W25](#w25)). Listen for events to log the rest:

```js
handle.on('error', (e) => console.warn('agent error', e))
handle.on('authError', (e) => console.warn('agent sign-in', e))
// element: el.addEventListener('snowflake-agent:authError', (ev) => console.warn(ev.detail))
```

The token never appears in these events. Redact tokens and `X-Edge-Session` values before sharing a HAR file.

### Logs

Container:

```sql
SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK', 0, 'agents-websdk-app', 100);
```

Worker (from `packages/web-sdk-edge`; add `--env privatelink` in that mode):

```bash
npx wrangler tail agents-embed-web-sdk
```

Node edge:

```bash
docker logs --tail 100 <edge container>
```

Snowflake sign-ins for the PAT user, or for a mapped test user:

```sql
SELECT event_timestamp, user_name, client_ip, reported_client_type, error_code, error_message
FROM SNOWFLAKE.ACCOUNT_USAGE.LOGIN_HISTORY
WHERE user_name = 'AGENTS_WEBSDK_SVC' AND event_timestamp > DATEADD(hour, -2, CURRENT_TIMESTAMP())
ORDER BY event_timestamp DESC LIMIT 20;
```

`ACCOUNT_USAGE` lags by up to two hours; `TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY_BY_USER(...))` is current.

### Snowflake error codes

| Code | Meaning | Entry |
|---|---|---|
| 390422 | Network policy blocked the caller's IP | [W19](#w19) |
| 390303 | Invalid OAuth access token (issuer, audience, key, or user mapping) | [W15](#w15) |
| 390318 | OAuth access token expired | [W15](#w15) |

### Expected, not errors

- `GET /api/config` passes the edge without a session (same-origin only) and holds only public config. In `embedder-jwt`
  and `oidc` the container answers it 401 until a user session exists; the SPA reads it after sign-in.
- `/` and `/index.html` on the edge are 404; only `/embed/`, `/sdk.js`, `/sdk.mjs`, `/session/*`, `/api/*` and `/healthz` exist.
- `/embed` redirects (308) to `/embed/`.
- In `pat` and `keypair-service` modes, every user shares one identity and one thread history (`perUserHistory:false`).
- A reload mints a new session; nothing is stored in cookies or `localStorage`.
- Rotating `EDGE_SESSION_SECRET` signs everyone out once.
- `Token already used` when a page replays a token: the replay check is per edge instance and best effort, so keep TTLs short.

### Quick fixes

| Symptom | First thing to run |
|---|---|
| Anything after install | `validate-env.sh --live` |
| Blank frame | `curl -sI <edge>/embed/ \| grep -i content-security-policy` |
| 403 at sign-in | Add the page origin to `ALLOWED_EMBED_ORIGINS`, then `set-edge-secrets.sh` and `deploy-edge.sh` |
| 401 at sign-in | Decode the token and compare `iss`, `aud`, `exp - iat` with `.env` |
| 5xx after recreating the service | `SHOW ENDPOINTS IN SERVICE AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK;` and update `SPCS_BASE` |
| Chat never answers | `SYSTEM$GET_SERVICE_LOGS(...)` for 390422, then `set-svc-network-policy.sh` |
| Actions refused | In the signed-in page's network tab, check `writebackKinds` in the `/api/config` response against `allowedActions` |
