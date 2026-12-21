# Sigma troubleshooting

Failures you can hit while installing or using Snowflake Agents for Sigma Computing (Unofficial). Install steps are in
[sigma-install.md](sigma-install.md). Private connectivity failures (SGPL1-4, and the shared PL1-PL14) are in
[sigma-private-connectivity.md](sigma-private-connectivity.md) and [private-connectivity.md](../private-connectivity.md).

## How the edge gates requests

- POSTs need an `Origin` on the allow-list: the edge's own origin, `ALLOWED_ORIGIN` (comma-separated bare https origins, default
  `https://app.sigmacomputing.com`), and localhost only when `SIGMA_ALLOW_LOCALHOST_ORIGIN=1` (dev). Sigma tenant hosts are not
  wildcard-allowed for the API.
- `/api/config` (GET/HEAD), `/oauth/*` and `/healthz` need no session. Every other `/api/*` call carries `X-Edge-Session`; the edge then
  attaches `SPCS_PAT`. `SIGMA_EDGE_SESSION=required` (default) answers a sessionless call 401, or 500 when `EDGE_SESSION_SECRET` is
  missing; `optional` (legacy opt-in) still forwards it.
- `POST /session/*` refuses a missing `Origin` and `Origin: null` with 403 `Forbidden origin`. The OAuth modes use `/session/oauth`, the
  service modes `/session/service`; the other mode's route answers 409. A service session is bound to the origin that minted it.
- The edge sends `Content-Security-Policy: frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com` (or
  `SIGMA_FRAME_ANCESTORS`).

So the edge probe in [sigma-install.md § 7](sigma-install.md#7-verify) gets the edge's own `401` or `403`, and scripts that omit `Origin`
fail with `Forbidden origin`.

## How to read this section

Errors are grouped by when you hit them:

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails before the plugin loads.
- [2. After install](#2-after-install-errors-in-the-plugin): the plugin loads, but sign-in, the agent list or a chat fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, **Cause**, **Fix**, and **Verify** where a check exists.
Entry IDs (I3, SG7 and so on) are stable: scripts and skills cite them.

Four rules save time:

- **Fix in order.** On a fresh install each error hides the next.
- **Re-run the same script.** Most install errors are a wrong or missing value in `apps/sigma/.env`; the scripts are idempotent.
- **Confirm the account before changing anything.** `SELECT CURRENT_ACCOUNT_NAME();` must be the account that hosts the SPCS ingress.
- **Each network hop has its own policy.** Edge to SPCS ingress is the *PAT user's* policy; the container to Cortex is the PAT user's
  (service modes) or the *security integration's* (OAuth modes). Never edit `ACCOUNT_VPN_POLICY_SE` or the account policy. For which policy
  each hop uses, see [Network policies](sigma-install.md#network-policies).

> **Redact before you screenshot.** Never capture bearer tokens, PATs, client secrets, or HAR/header dumps. Blur org, workbook and
> account identifiers.

Sigma-specific rule: the plugin runs inside Sigma's iframe, so the browser's DevTools show two frames. Select the plugin frame (the edge
origin) in the console and network panels before reading errors.

## 1. During install: script and deploy errors

These happen while you run the [install](sigma-install.md#2-install-path-a) steps.

### I3. Docker daemon not running

**Symptom.** `push-dev-image.sh` or `deploy-spcs.sh` fails to connect to the Docker API.

**Cause.** Docker Desktop is not running.

**Fix.** `open -a Docker`, wait for it to settle, then check `docker info >/dev/null 2>&1 && echo up || echo down` and re-run.

### I4. IMAGE_REPO path

**Symptom.** The service cannot find the image, or you are unsure which repository URL to use.

**Cause.** The scripts read `AGENTS_SIGMA_APP_DB.PUBLIC.IMAGE_REPO`. The image path is
`/agents_sigma_app_db/public/image_repo/agents-sigma-app:latest`.

**Fix.** Run `snow sql -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_SIGMA_APP_DB.PUBLIC"` and use `repository_url` with no scheme and no
trailing `/agents-sigma-app`.

### I14. wrangler `workers.dev` subdomain or Worker name

**Symptom.** The subdomain is not registered, secrets landed on a different Worker, or `/api/*` returns 500 `Edge misconfigured`.

**Cause.** The deployed Worker name differs from `EDGE_WORKER_NAME` (default `agents-embed-sigma`). `deploy-edge.sh` deploys under
`EDGE_WORKER_NAME` whatever `name` `packages/sigma-edge/wrangler.jsonc` carries, so a Worker you deployed by hand with plain `wrangler
deploy` is a different Worker. The account may also have no `workers.dev` subdomain.

**Fix.** Register the `workers.dev` subdomain once, keep the Worker name `agents-embed-sigma`, then re-run `set-edge-secrets.sh` and
`deploy-edge.sh`. Invoke Wrangler from `packages/sigma-edge`. `pages.dev` hosts are rejected.

**Verify.** `npx wrangler secret list --name agents-embed-sigma` lists `SPCS_BASE`, `SPCS_PAT`, `EDGE_SESSION_SECRET` and, in the service
modes, `SIGMA_SHARED_SECRET` (names only; never read values).

### I15. PAT not set / 26-character "secret"

**Symptom.** Ingress calls fail authentication, or the stored secret is only about 26 characters.

**Cause.** You captured `token_name` instead of `token_secret` from `ALTER USER ... ADD PROGRAMMATIC ACCESS TOKEN`.

**Fix.** `bash apps/sigma/scripts/mint-svc-pat.sh --replace --apply` re-mints `AGENTS_SIGMA_INGRESS_PAT` with
`ROLE_RESTRICTION = 'AGENTS_SIGMA_USER'` and saves its `token_secret` (typically about 223 characters) as `SPCS_PAT` without printing it.
Then `set-edge-secrets.sh` and `deploy-edge.sh --no-build`.

### I17. `/api/*` 500, Cloudflare 1101

**Symptom.** Every `/api/*` call returns 500 or Cloudflare error 1101.

**Cause.** The Worker `SPCS_BASE` is a placeholder or empty.

**Fix.** `deploy-spcs.sh --create` saves the ingress URL as `SPCS_BASE`, and `set-edge-secrets.sh` refuses an empty one. For a service
created another way, put the `ingress_url` from `SHOW ENDPOINTS IN SERVICE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA` (with `https://`) in
`apps/sigma/.env` `SPCS_BASE`. Then run `set-edge-secrets.sh` and `deploy-edge.sh --no-build`.

### I-svc. Service owned by ACCOUNTADMIN

**Symptom.** Ingress RBAC misbehaves (unexpected 403s).

**Cause.** The service was created while ACCOUNTADMIN was active.

**Fix.** Drop it and recreate it as SYSADMIN: `deploy-spcs.sh --create` runs `CREATE SERVICE` under `USE ROLE SYSADMIN`.

### I18. `deploy-spcs.sh --create` or `--respec` refuses

**Symptom.** It stops before the build with one of:

| Message | Fix |
| --- | --- |
| `the <mode> spec mounts secrets that do not exist …` | `fill-dev-secrets.sh`, then re-run. The OAuth client secret comes from `create-oauth-integration.sh --apply`. |
| `SIGMA_AUTH_MODE=local-pat is loopback-only and is never rendered` | Set `snowflake-oauth` (default), `external-oauth` or `keypair-service`. |
| `SIGMA_AUTH_MODE=pat needs ALLOW_INSECURE_AUTH_MODE=1` | Use a production mode; `pat` on SPCS is for tests. |
| `… already exists. Drop --create …` | Roll it with `deploy-spcs.sh`, or `--respec` to re-apply the rendered spec. |

A plain `deploy-spcs.sh` that warns `the service runs SIGMA_AUTH_MODE=local-pat but .env says …` keeps the live spec; run
`deploy-spcs.sh --respec` to move the service to the `.env` mode.

### I-secret. 500 `Proxy misconfigured: missing EDGE_SESSION_SECRET`

**Symptom.** `POST /session/oauth` or `/session/service` answers 500 with that body.

**Cause.** `EDGE_SESSION_SECRET` is not set on the Worker, or you ran `secret put` and did not redeploy (warm isolates keep old values).

**Fix.** `bash apps/sigma/scripts/set-edge-secrets.sh` (it generates the secret if absent), then
`bash apps/sigma/scripts/deploy-edge.sh --public`.

## 2. After install: errors in the plugin

### SG-session. 401 `{"error":"Unauthorized"}` (no `code` field)

**Symptom.** `GET /api/threads` is 401 with a ~24-byte body `{"error":"Unauthorized"}`. Either the edge refused the call (no or invalid
`X-Edge-Session`, which the default `SIGMA_EDGE_SESSION=required` refuses; or a session minted under another auth mode, origin or
secret), or the call reached
the SPCS `resolveAuth` gate without a usable credential. Not 390422.

**Cause.** Service modes (`pat`, `local-pat`, `keypair-service`): the Worker did not attach the shared secret (`SIGMA_SHARED_SECRET` or
`SIGMA_AUTH_MODE` missing on the Worker, or `secret put` without `deploy-edge.sh`). `EDGE_SESSION_SECRET` rotated or changed between
Worker isolates (sessions no longer open; the SPA re-mints once). `snowflake-oauth` and `external-oauth`: no live sid (popup blocked or
expired). A session minted by another host's edge cannot open here: the issuer and salt are `agents-embed-sigma-edge`. A script or an
old SPA build that calls `/api` without minting a session first also lands here; it only worked under the legacy `optional` setting.

**Fix.** `bash apps/sigma/scripts/set-edge-secrets.sh` then `bash apps/sigma/scripts/deploy-edge.sh --public`. OAuth modes: allow popups
and sign in again.

**Verify.** The browser request to `/api/threads` is no longer that 24-byte 401. An unauthenticated `curl` without `Origin` is still 401
or 403 ([smoke test](sigma-install.md#7-verify)).

### SG7. Incoming request with IP/Token is not allowed (Cloudflare)

**Symptom.** 401 `Incoming request with IP/Token <public-ip> is not allowed`. The IP is a Cloudflare range (`104.16/13`, `172.64/13`,
`162.158/15`, ...), not the SPCS NAT and not `10.x`.

![The plugin showing Snowflake's IP-not-allowed message](images/sigma-error-ip-not-allowed.png)

**Cause.** The Worker authenticates to ingress with `SPCS_PAT`, so Snowflake evaluates the **PAT user's** network policy against a
Cloudflare egress IP. The account policy is not the lever.

**Fix.**

```bash
bash apps/sigma/scripts/set-svc-network-policy.sh            # dry run
bash apps/sigma/scripts/set-svc-network-policy.sh --apply
```

**Verify.** Reload the plugin. A laptop PAT call to the ingress is blocked by design.

### SG8. `network_policy_blocked` (SPCS → Cortex NAT)

**Symptom.** The plugin banner reads "Your Snowflake account's network policy is blocking this connection". `/api/threads` is 401 with
`code: network_policy_blocked` (Snowflake **390422**). The chat **did** reach SPCS (not SG-session).

![The plugin's network-policy banner](images/sigma-error-network-policy.png)

**Cause.** In the service modes the container calls Cortex from the compute-pool public NAT. A Cloudflare-only
`AGENTS_SIGMA_INGRESS_POLICY` lets the Worker in and then blocks that NAT. The range is region-specific; do not copy one from another
account. Do not `ALTER SECURITY INTEGRATION` for the service modes.

**Fix.** Read the blocked IP, check it is the compute-pool NAT ([spcs-nat.md](../spcs-nat.md) covers the 390422 rows and the service log),
then re-apply the user policy with its `/24`. The script prints blocked IPs as candidates but adds them only with `--nat-cidr` or
`--allow-observed`:

```sql
USE DATABASE AGENTS_SIGMA_APP_DB;
SELECT event_timestamp, user_name, client_ip, error_code
FROM TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY(RESULT_LIMIT => 50))
WHERE user_name = 'AGENTS_SIGMA_SVC' AND is_success = 'NO'
ORDER BY event_timestamp DESC;
```

```bash
bash apps/sigma/scripts/set-svc-network-policy.sh      # dry run: lists candidate /24s
bash apps/sigma/scripts/set-svc-network-policy.sh --nat-cidr <observed-prefix>/24 --apply
```

The pool can egress from several addresses in the `/24`, so some turns succeed and others are blocked until the range is merged.
For keypair-service e2e runs, `e2e-stack.sh up` warns when the policy holds no `/24`; pass `--user AGENTS_SIGMA_E2E_KEYPAIR_<RUN>`
to the script to merge from that user's blocked logins.

Allow the `/24`, not a single IP. Never allowlist a private `10.x`. If `client_ip` is `10.x`, the call took
`SNOWFLAKE_HOST_MODE=internal`; keep `account` ([395090](#other-failures)).

**Verify.** Same-origin `GET /api/threads` is 200 and the thread list loads.

### SG9. Sign-in 502 `invalid_client` (snowflake-oauth)

**Symptom.** The popup shows `{"error":"Token exchange failed"}` (502). The container log has
`oauth token-request failed: ... 400 invalid_client`. When the edge cannot start sign-in at all, the plugin reads "Could not start sign-in.
Try again in a moment." (in the service modes, "Could not connect to the agent service. Try again in a moment.").

![The plugin when the edge cannot start a session (service-mode wording shown)](images/sigma-error-signin-failed.png)

**Cause.** Usually not the client credentials. Snowflake evaluates the token request against the integration's network policy, or the
account policy when the integration has none, and reports a block as `invalid_client`. The user's own policy is not consulted, so
loosening it does not help. A VPN-only account policy that omits the SPCS egress ranges causes this. The tell: the same request succeeds
from an allowed IP, and `LOGIN_HISTORY` shows the container's other calls arriving from egress IPs.

**Fix.** The integration's policy must allow the SPCS egress. `create-oauth-integration.sh` attaches `AGENTS_SIGMA_INGRESS_POLICY` to
`AGENTS_SIGMA_OAUTH`, so add the pool NAT `/24` to it with `set-svc-network-policy.sh --nat-cidr <prefix>/24 --apply`
([spcs-nat.md](../spcs-nat.md)). For an integration created by hand, attach a policy that allows `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()`.
Do not edit the account network policy.

```sql
ALTER SECURITY INTEGRATION <integration> SET NETWORK_POLICY = <policy>;
-- rollback: ALTER SECURITY INTEGRATION <integration> UNSET NETWORK_POLICY;
```

Full SQL in [Network policies](sigma-install.md#network-policies).

If the popup shows Snowflake's own "IP not allowed" page **before** the redirect back, the authorize step was blocked. That is the
signing-in user's policy (or the account's), not the integration's.

**Verify.** The popup shows *Signed in*, the plugin loads the agent list, and `LOGIN_HISTORY` for the user has `is_success = YES` rows with
`first_authentication_factor = OAUTH_ACCESS_TOKEN` from the egress IPs.

### SG10. `network_policy_blocked` after Entra sign-in (`external-oauth`)

**Symptom.** The Entra popup closes and the composer enables, then a turn shows Snowflake's copy *Your Snowflake account's network policy
is blocking this connection* (`390422`), as in [SG8](#sg8-network_policy_blocked-spcs--cortex-nat).

**Cause.** Cortex runs as the mapped Snowflake user from SPCS egress. With no `NETWORK_POLICY` on the External OAuth integration,
Snowflake uses the **account** policy (for example a VPN-only list). The user's own policy is not consulted.

**Fix.** Attach the same ingress policy used for the integration in snowflake-oauth (Cloudflare ranges plus the compute-pool NAT `/24`;
[spcs-nat.md](../spcs-nat.md)), or a policy of the SPCS egress ranges. Do not edit the account network policy.

```sql
ALTER SECURITY INTEGRATION <external-oauth-integration> SET NETWORK_POLICY = <policy>;
-- rollback: ALTER SECURITY INTEGRATION <external-oauth-integration> UNSET NETWORK_POLICY;
```

**Verify.** `LOGIN_HISTORY` for the mapped user shows `is_success = YES` from the egress IPs; `CURRENT_USER()` in chat is that mapped
user, not the service PAT user.

Related Entra and broker failures (read the popup's Network tab on `/oauth/callback`, not the Sigma page's):

| Symptom | Cause |
| --- | --- |
| Popup shows `AADSTS50011` redirect URI mismatch | The **client** app (`EXTERNAL_OAUTH_CLIENT_ID`) lacks `<SIGMA_EDGE_URL>/oauth/callback`. Add it in Entra **Authentication** next to the existing URIs (`az ad app update --web-redirect-uris` replaces the whole list). A new edge host or Worker name needs its own entry |
| 401 `Token validation failed` | `jwtVerify` rejected issuer, `aud`, JWKS, or missing `upn` / `preferred_username`. Align `requestedAccessTokenVersion` with `EXTERNAL_OAUTH_AUDIENCE` (v1 issues `api://...`, v2 the resource GUID); add Access-token claim `upn` on the **resource** app |
| Poll `Unknown sid` (410) after a 401 | The ticket was dropped; expected |
| `/session/oauth` 409 | Sign-in not finished yet (poll again), or the other mode's route |
| Callback 500 / `ENOTFOUND login.microsoftonline.com` | EAI missing `ENTRA_EGRESS` |
| Turn errors with `agent_forbidden` (Cortex `399513`) though other agents answer | The token runs as the scope's `session:role:<ROLE>`, and that role lacks `USAGE` on this agent. Grant it (`GRANT USAGE ON AGENT <fqn> TO ROLE <ROLE>`). `e2e-agent.sh` grants each per-run agent to every role holding `USAGE` on `SUPERSTORE_360_AGENT`, plus the scope role (or `E2E_AGENT_ROLES`) |
| Composer enabled for a user who is not the Sigma user | Expected: there is no Sigma identity binding. The Entra login is the proof of identity |

### SG11. 302 from SPCS ingress

**Symptom.** Requests to the ingress are redirected (302) instead of served.

**Cause.** The edge sent `Authorization: Bearer ...`. Ingress needs the Snowflake scheme.

**Fix.** The edge must send `Authorization: Snowflake Token="<PAT>"`. Redeploy a current edge with `deploy-edge.sh`.

### SG12. 403 `Insufficient privileges` at ingress

**Symptom.** The edge reaches ingress but gets 403 `Insufficient privileges`.

**Cause.** The `SPCS_PAT` user lacks the endpoint service role.

**Fix.** `deploy-spcs.sh --create` grants it to `AGENTS_SIGMA_USER` and `AGENTS_SIGMA_SVC`; `validate-env.sh --live` reports it missing.
For a service created another way:

```sql
GRANT SERVICE ROLE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA!ALL_ENDPOINTS_USAGE TO USER AGENTS_SIGMA_SVC;
```

In zsh, quote SQL containing `!` in single quotes or a `<<'EOF'` heredoc.

### SG13. Empty agent list

**Symptom.** The picker shows no agents, or the agent says a tool is unavailable.

**Cause.** `AGENTS_SIGMA_USER` needs `USAGE` on the agent and its database and schema, plus `SNOWFLAKE.CORTEX_USER`. Missing tool grants do
not 500: the agent reports the tool as unavailable. `AGENT_ALLOW_LIST` may also exclude the agent.

**Fix.** Grant the missing privileges to `AGENTS_SIGMA_USER` (and, in the OAuth modes, to the signed-in user's role), or add the agent FQN
to `AGENT_ALLOW_LIST`.

If the author's **Agent** option names an agent that is not listed, the plugin ignores it and opens on the `/api/config` default
(`DEFAULT_AGENT_FQN`) or the first listed agent. Fix the option or the allow list so the pin takes effect.

A turn the agent refuses for missing privileges reads "You do not have access to that resource." (also the plugin side of
[SG12](#sg12-403-insufficient-privileges-at-ingress)).

![The plugin's access-denied message](images/sigma-error-agent-forbidden.png)

### SG14. Write-back chip missing or rejected

**Symptom.** The agent proposes an action but no chip appears, or the chip reads one of:

| Chip text | Meaning |
|---|---|
| "Sent `<control>` to Sigma, but Sigma did not confirm the change. Check the control." | Sigma did not deliver the control's variable update within 1.5 s. The write may still have landed |
| "Sigma refused the change to `<control>`: `<reason>`" | Sigma rejected the write; `<reason>` is Sigma's own error, often a value of the wrong type for the control |
| "`<control>` is not linked to a workbook control in the editor panel." | The `targets` slot for that control has no workbook control picked |
| "`"<name>"` is not a control on this plugin." | No bound control has that name (matched case-insensitively). The available names are not echoed into the chat |

![The write-back not-confirmed chip](images/sigma-error-writeback-not-confirmed.png)

**Cause.** Write-back is default-deny: effective = admin ceiling ∩ author toggle. The ceiling must set `allowWriteback` and allow the kind
(`setControl` or `clearControl`), and the plugin's `writeback` toggle must be on. The plugin writes by the control's bound ID, so a control
that Sigma has not delivered yet can be written but not confirmed ([SG20](#sg20-agent-says-it-cannot-filter-or-change-the-dashboard)).

**Fix.** Set `SIGMA_ALLOW_WRITEBACK=true` and `SIGMA_WRITEBACK_KINDS` (note the shipped `.env.example` ships them off), turn on `writeback`
and add the control to `targets` in the editor panel, then roll the service (`deploy-spcs.sh`). See
[sigma-install.md § 6](sigma-install.md#6-admin-ceiling). To see the control IDs, the bound names and Sigma's reply, run
`localStorage.sigmaDebug = '1'` in the plugin frame's console and reload; values are logged as type and count only.

**Verify.** The chip reads "Set `<control>` to ..." and the workbook control shows the new value.

### SG15. Plugin blank or blocked in Sigma

**Symptom.** The plugin element is empty, shows the browser's "refused to connect" frame, or the console says
`Refused to frame ... frame-ancestors`.

![A plugin element blocked by frame-ancestors](images/sigma-error-blank-plugin.png)

**Cause.** One of: the edge's `frame-ancestors` does not include the Sigma origin that is framing it (a custom or vanity Sigma domain);
the registered plugin URL is not the edge URL; the edge is down or `SIGMA_EDGE_URL` points at a different Worker; or the SPA was built
with a `VITE_SIGMA_AUTH_MODE` that does not match the server.

**Fix.** Check `curl -sI <SIGMA_EDGE_URL>/` and read `content-security-policy`. For a vanity domain set
`SIGMA_FRAME_ANCESTORS="https://<your-sigma-host>"` (space-separated https origins; an invalid value falls back to the default) and run
`set-edge-secrets.sh` then `deploy-edge.sh`. Re-check the plugin URL in Administration → Custom plugins.

**Verify.** The plugin renders the agent picker and composer inside the workbook.

### SG16. Plugin not in the plugin menu

**Symptom.** `snowflake-agents-dev` does not appear when adding an element to the workbook.

**Cause.** The plugin was not registered (the scripts never modify Sigma), registered in a different org, or the workbook author lacks
access to Custom plugins.

**Fix.** You do this step by hand: Administration → Custom plugins → add `snowflake-agents-dev` with Production URL `SIGMA_EDGE_URL` and
Development URL `http://localhost:5173` ([sigma-install.md § 3](sigma-install.md#3-register-the-plugin-and-build-the-workbook-manual)).
The existing `snowflake-cowork` plugin is a different plugin; leave it alone.

### SG20. Agent says it cannot filter or change the dashboard

**Symptom.** With controls bound and "Let the agent change controls" on, the agent answers that it cannot filter Sigma and asks what data you want.

**Cause.** Sigma keys every variable by the ID of the workbook control the author picked in the editor panel, not by the option name (`control1`). The plugin looks the control up and writes to it by that ID. If a control slot is empty, or Sigma has not delivered its variable, the request lists `Controls not yet received from Sigma: control1, …` and write-back stays off. A write to the option name instead of the ID fails with `Control variable name: control1 not found`. Turn on `localStorage.sigmaDebug = '1'` and reload to log each `[sigma] bind variable` and `variable update` event with the control ID.

**Fix.** Pick a workbook control for each slot in the editor panel. If Sigma still delivers nothing, fill in "Control N name" beside each control: the control's name (for example `Region`), or `Name | type` for non-text controls (`Order-Date | date-range`, `Sales-Amount | number-range`; types are text, number, date, boolean, with optional `-list` or `-range`). The agent then sees the control by that name, without its current value, and can change it. Once Sigma delivers the variable, its own name and type win.

### SG17. Workbook controls or columns missing in the plugin

**Symptom.** The editor panel lists no `source`, `columns` or `targets`, or the agent answers without the element's data.

**Cause.** The plugin element is not bound to a table element and controls in the workbook; or `includeData` is off; or the ceiling sets
`SIGMA_ALLOW_SUMMARY_DATA=false`, in which case only the schema is sent. Row caps are `min(author, 100, ceiling.maxSummaryRows)`, the
context is capped at 16 KiB and 40 fields.

**Fix.** Bind `source` to the table element and pick its columns under `columns` ([SG28](#sg28-agent-sees-the-columns-but-no-data-rows)), and add the `Region`, `Order-Date` (date-range) and `Sales-Amount` (number-range) controls to `targets`.
Turn on `includeData`, and raise the ceiling if you want rows (`SIGMA_ALLOW_SUMMARY_DATA=true`, `SIGMA_MAX_SUMMARY_ROWS`).

### SG18. Live specs skip: saved Sigma session missing or expired

**Symptom.** Live Playwright specs report skipped, not failed, or the run opens Sigma's login page.

**Cause.** `apps/sigma/e2e/.auth/sigma.json` is missing or the SSO session in it expired.

**Fix.** You run `bash apps/sigma/e2e/save-session.sh` once and sign in; it rewrites the file. The file is gitignored; never commit it.

### SG19. Sign-in popup blocked

**Symptom.** Clicking sign-in does nothing, or the browser shows a "popup blocked" notice. In `snowflake-oauth` and `external-oauth` there
is no way to authenticate without the popup.

**Cause.** The browser blocked `window.open(/oauth/start)`, for example because the click was not a user gesture or popups for the edge
origin are disabled. The plugin reads "The sign-in popup was blocked. Allow popups for this site and try again."

![The plugin's popup-blocked message](images/sigma-error-popup-blocked.png)

**Fix.** Allow popups for the edge origin, then click sign-in again. The plugin has no link fallback, so if popups stay blocked in the
target Sigma org, decide on a different auth mode (`keypair-service` or `pat`) before changing the default.

### SG21. CORS error on `/api/*` or `/session/*`

**Symptom.** The plugin frame's console shows a CORS error on `/api/*` or `/session/*`.

**Cause.** The production plugin calls its own edge origin, so it never needs CORS. A CORS error means the SPA was loaded from another
origin (the Development URL `http://localhost:5173` against a deployed edge without `SIGMA_ALLOW_LOCALHOST_ORIGIN=1`), the registered
plugin URL is not the edge, or `ALLOWED_ORIGIN` does not list the origin making the call. Only `/api/config` answers another origin with
CORS headers.

**Fix.** Register the edge URL as the plugin's Production URL and open the workbook in view mode. For local dev, set
`SIGMA_ALLOW_LOCALHOST_ORIGIN=1` on a dev edge only. Check `ALLOWED_ORIGIN`, then run `set-edge-secrets.sh` and `deploy-edge.sh`.

**Verify.** `smoke-test.sh` passes its `CORS allows <origin>` check.

### SG22. Old behavior after a redeploy

**Symptom.** After `deploy-edge.sh` the plugin still behaves like the previous build.

**Cause.** The page was loaded before the deploy and keeps running the old bundle until it reloads. The Node edge serves `index.html`
with `no-cache` and the hashed assets as immutable, so a reload always picks up the new build.

**Fix.** Reload the workbook (a hard reload if needed). If you changed `SIGMA_AUTH_MODE`, also roll the service (`deploy-spcs.sh`): the
SPA bakes the mode in at build time ([SG15](#sg15-plugin-blank-or-blocked-in-sigma)).

### SG23. Signed out or thread gone after a reload or in a new tab

**Symptom.** After a reload or in a new tab the plugin asks to sign in again, or the open thread is no longer selected.

**Cause.** Expected in the OAuth modes: the sign-in sid lives in the plugin frame's `sessionStorage`, so a new tab starts signed out.
Threads are stored on the server per Snowflake user, so the thread list returns after sign-in. In the service modes every viewer shares
the service user's history.

**Fix.** None needed. Sign in again and open the thread from the list.

### SG24. Plugin stays on `Connecting...`

**Symptom.** The plugin shows *Connecting...* and never shows the composer, the sign-in prompt or an error.

**Cause.** A session request is hanging: the viewer's network cannot reach the edge, or the edge cannot reach the SPCS ingress and the
request has not timed out yet.

**Fix.** In the plugin frame's network tab, check `/api/config` and `/session/*`. Run `curl -sI <SIGMA_EDGE_URL>/healthz` from the
viewer's network, then `smoke-test.sh`. For `hybrid` and `privatelink`, see [sigma-private-connectivity.md](sigma-private-connectivity.md).

### SG25. Plugin cramped in a narrow element

**Symptom.** In a narrow element the composer and messages overlap or clip.

**Cause.** The plugin element is narrower than the chat layout supports.

**Fix.** Give the element at least about 320 px of width.

### SG26. 403 `Forbidden origin` or 401 on a service session

**Symptom.** In `pat`, `local-pat` or `keypair-service`: `POST /session/service` answers 403 `Forbidden origin`, or `/api/*` with a valid
session answers 401.

**Cause.** `/session/*` refuses a request with no `Origin` or `Origin: null` (a script, or a sandboxed frame without `allow-same-origin`).
A service session is bound to the origin that minted it: a call from a different `Origin` is 401, and a call with no `Origin` is accepted
only for a same-origin read from the edge's own origin.

**Fix.** Open the plugin from the registered edge URL inside Sigma. Scripts and probes must send an allowed `Origin`. Do not add `null`
or a wildcard to `ALLOWED_ORIGIN`.

**Verify.** `smoke-test.sh` reports `/session/service with Origin 'none' 403` and `/session/service with Origin 'null' 403`.

### SG27. Sign-in fails with a 404 on `/session/*`

**Symptom.** A production plugin returns to the sign-in prompt after a successful popup (OAuth modes), or reads "Could not connect to
the agent service" (service modes). The network tab shows `/session/oauth` or `/session/service` as 404.

**Cause.** No Sigma edge is in front of the SPA: the plugin URL points at the SPCS ingress or another host's edge, or the edge is an old
build without the session routes. A production build never falls back to direct mode on a 404; that needs `VITE_SIGMA_ALLOW_DIRECT=1`,
which is for local dev and the e2e harness only.

**Fix.** Point the plugin's Production URL at `SIGMA_EDGE_URL` and redeploy the edge with `deploy-edge.sh`. Do not build with
`VITE_SIGMA_ALLOW_DIRECT=1` to work around it.

### SG28. Agent sees the columns but no data rows

**Symptom.** The agent names the element's columns but says it has no rows, and the request carries `Columns:` with no `Data rows (` block.

**Cause.** Sigma sends rows only for the columns picked in the plugin's `columns` option. With `source` bound and no columns picked, the
schema arrives and the rows do not. `includeData` off or `SIGMA_ALLOW_SUMMARY_DATA=false` has the same effect ([SG17](#sg17-workbook-controls-or-columns-missing-in-the-plugin)).

**Fix.** In the editor panel, pick the columns the agent should read under `columns`. The live e2e specs D4 and D5 skip with
"no data rows from Sigma" until the test workbook has columns picked.

**Verify.** With `localStorage.sigmaDebug = '1'`, the `preamble` debug line shows `rows` above 0.

### SG29. Range controls read as empty, or old behavior in the plugin

**Symptom.** The agent reports a date-range or number-range control as `(empty)` while the workbook shows a value, or a date range reads as
`{"type":"fixed",...}`.

**Cause.** Sigma delivers a range as `defaultValue: { type, min, max }` with no `value`, dates as epoch milliseconds, and echoes a written date
bound as `{ type: 'fixed', date: <ms> }`. Plugin builds before this release read only `value`. Sigma may also be serving a cached plugin bundle.

**Fix.** Redeploy the edge (`deploy-edge.sh`) so it serves the current plugin build, then hard-reload the workbook ([SG22](#sg22-old-behavior-after-a-redeploy)).
For the e2e harness, rebuild it with `npm run build:sigma:harness`.

**Verify.** The request reads, for example, `Order-Date (date-range) = 2024-02-01 to 2024-03-31`.

### SG30. Write-back turns off after the sign-in expires

**Symptom.** Write-back worked, then after the Snowflake token expired and you signed in again the agent stops proposing control changes.

**Cause.** Plugin builds before this release fetched the admin ceiling once; after a re-sign-in the cached ceiling stayed at the default
(write-back off). The current build refetches the ceiling after every sign-in.

**Fix.** Redeploy the edge and reload the workbook. If it persists, turn on `localStorage.sigmaDebug = '1'` and check the `preamble`
debug line's `ceilingWriteback`; if it is false, the server ceiling is off ([SG14](#sg14-write-back-chip-missing-or-rejected)).

**Verify.** The `preamble` debug line shows `ceilingWriteback: true` and the agent's `sigma-action` blocks apply.

### Other failures

| Symptom | Likely cause |
| --- | --- |
| Popup blocked | Sigma's iframe needs popups for `/oauth/start` ([SG19](#sg19-sign-in-popup-blocked)) |
| Popup says "Return to the app that started sign-in." and stays open | The popup lost its opener (opened from a link, or a browser policy cut it), so it did not hand back its completion code. Close it and sign in again from the plugin; the held sign-in expires after 120 s |
| 401 `Token validation failed` after Entra | `aud` / token version / missing `upn` ([SG10](#sg10-network_policy_blocked-after-entra-sign-in-external-oauth)) |
| Composer then 390422 (`external-oauth`) | No `NETWORK_POLICY` on the External OAuth integration ([SG10](#sg10-network_policy_blocked-after-entra-sign-in-external-oauth)) |
| 403 `Forbidden origin` | `Origin` is not the edge, `ALLOWED_ORIGIN` or an enabled localhost. A missing or `null` Origin is always refused on `/session/*` ([SG26](#sg26-403-forbidden-origin-or-401-on-a-service-session)) |
| 500 / Cloudflare 1101 | Placeholder or empty `SPCS_BASE` on the Worker ([I17](#i17-api-500-cloudflare-1101)) |
| Key-pair JWT 401 | `sub` must be `ACCOUNT.USER` without the SHA256 fingerprint; `iss` is `ACCOUNT.USER.SHA256:<fp>` |
| `395090` | `SNOWFLAKE_HOST_MODE=internal`; use `account` |
| Service refuses to start in `pat` / `local-pat` | `NODE_ENV=production` or a non-loopback bind (set `ALLOW_INSECURE_AUTH_MODE=1` only for dev) |
| Service refuses `SNOWFLAKE_PAT` | `SIGMA_SHARED_SECRET` shorter than 32 characters |
| 401 after changing a secret | You ran `secret put` and did not redeploy the edge |
| `/api/*` 401 in `pat` / `keypair-service` from a tool that sends `X-User-Access-Token` | Expected: only `local-pat` accepts a browser-held token; the service modes use the service credential |
| Sessionless `/api/*` 401 that used to work | The default is now `SIGMA_EDGE_SESSION=required` ([SG-session](#sg-session-401-errorunauthorized-no-code-field)) |

## 3. Diagnostics (not errors)

### Reading the SPCS container log

SYSADMIN:

```bash
snow sql --role SYSADMIN -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA',0,'agents-sigma-app',400)"
```

### Checking which policy blocked a call

Use the `LOGIN_HISTORY` queries in [Network policies](sigma-install.md#network-policies) and read `client_ip`, `error_code` and
`reported_client_type`. Cloudflare ranges point at the PAT user's policy; SPCS egress or NAT ranges point at the PAT user (service modes)
or the security integration (OAuth modes). `LOGIN_HISTORY` needs a current database and looks back at most 7 days. [spcs-nat.md](../spcs-nat.md)
explains reading the NAT `/24`.

### Quick fixes

| Need | Run |
|---|---|
| Re-apply edge secrets | `bash apps/sigma/scripts/set-edge-secrets.sh` then `bash apps/sigma/scripts/deploy-edge.sh --public` |
| Check `.env` | `bash apps/sigma/scripts/validate-env.sh [--live]` (`--live` adds the edge `/healthz` and read-only grant, policy and `READY` checks) |
| Apply a `.env` auth-mode, OAuth or ceiling change | `bash apps/sigma/scripts/fill-dev-secrets.sh` then `bash apps/sigma/scripts/deploy-spcs.sh --respec` |
| Post-deploy probe | `SIGMA_EDGE_URL=https://<edge host> CONN=<snow connection> bash apps/sigma/scripts/smoke-test.sh` (service `READY` needs `CONN` or `SERVICE`) |
| Roll the container | `bash apps/sigma/scripts/deploy-spcs.sh` |

More probes for Cortex Code operators: [`skills/sigma-deploy/references/failures.md`](../../skills/sigma-deploy/references/failures.md).
