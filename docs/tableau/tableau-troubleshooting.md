# Tableau troubleshooting

Failures you can hit while installing or using Snowflake Agents for Tableau (Unofficial). Install steps are in
[tableau-install.md](tableau-install.md). Native App (Path B) steps and failures (TBN1-6) are in
[tableau-native-app.md](tableau-native-app.md); private connectivity failures (TBPL1-4, and the shared PL1-PL14) are in
[tableau-private-connectivity.md](tableau-private-connectivity.md) and [private-connectivity.md](../private-connectivity.md).

## How the edge gates requests

- POSTs need an `Origin` on the allow-list: Tableau Cloud pod origins, localhost, or `ALLOWED_ORIGIN`. Tableau Cloud tenant hosts are
  not wildcard-allowed.
- `/api/config` (GET/HEAD), `/oauth/*` and `/healthz` need no session. Every other `/api/*` call carries `X-Edge-Session`; the edge then
  attaches `SPCS_PAT`. `TABLEAU_EDGE_SESSION=optional` (default) still forwards a sessionless call; `required` answers 401.
- `POST /session/*` refuses `Origin: null`. In the service modes the other mode's route answers 409.

So the edge probe in [tableau-install.md § 2](tableau-install.md#2-install-path-a-standalone-spcs) step 8 gets the edge's own `401` or
`403`, and scripts that omit `Origin` fail with `Forbidden origin`.

## How to read this section

Errors are grouped by when you hit them:

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails before the extension loads.
- [2. After install](#2-after-install-errors-in-the-extension): the extension loads, but sign-in, the agent list or a chat fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, an optional screenshot, **Cause**, **Fix**, and
**Verify** where a check exists. Entry IDs (I3, T7 and so on) are stable: scripts and skills cite them.

Four rules save time:

- **Fix in order.** On a fresh install each error hides the next.
- **Re-run the same script.** Most install errors are a wrong or missing value in `apps/tableau/.env`; the scripts are idempotent.
- **Confirm the account before changing anything.** `SELECT CURRENT_ACCOUNT_NAME();` must be the account that hosts the SPCS ingress.
- **Each network hop has its own policy.** Edge to SPCS ingress is the *PAT user's* policy; the container to Cortex is the PAT user's
  (`local-pat`) or the *security integration's* (OAuth modes). Tableau T-numbers are **not** Teams T7/T8: Teams T8 attaches the NAT range
  to `CORTEX_TEAMS_OAUTH`, while Tableau `local-pat` puts Cloudflare **and** NAT on the PAT user. Never edit `ACCOUNT_VPN_POLICY_SE` or
  the account policy. For which policy each hop uses, see [Network policies](tableau-install.md#network-policies).

> **Redact before you screenshot.** Never capture bearer tokens, PATs, client secrets, or HAR/header dumps. Blur tenant, org, site and
> account identifiers.

## 1. During install: script and deploy errors

These happen while you run the [install](tableau-install.md#2-install-path-a-standalone-spcs) steps.

### I3. Docker daemon not running

**Symptom.** `push-dev-image.sh` or `deploy-spcs.sh` fails to connect to the Docker API.

<!-- TODO screenshot: terminal showing the docker.sock connection error. -->

**Cause.** Docker Desktop is not running.

**Fix.** `open -a Docker`, wait for it to settle, then check `docker info >/dev/null 2>&1 && echo up || echo down` and re-run.

### I4. IMAGE_REPO vs NA_IMAGE_REPO

**Symptom.** The service cannot find the image, or you are unsure which repository URL to use.

**Cause.** Path A reads `AGENTS_TABLEAU_APP_DB.PUBLIC.IMAGE_REPO`; Path B reads `NA_IMAGE_REPO`.

**Fix.** Run `snow sql -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_TABLEAU_APP_DB.PUBLIC"` and use `repository_url` with no scheme and
no trailing `/agents-tableau-app`.

### I14. wrangler `workers.dev` subdomain or Worker name

**Symptom.** The subdomain is not registered, secrets landed on a different Worker, or `/api/*` returns 500 `Edge misconfigured`.

**Cause.** The Worker name differs from `agents-embed-tableau`, or the account has no `workers.dev` subdomain.

**Fix.** Register the `workers.dev` subdomain once, keep the Worker name `agents-embed-tableau`, then re-run `set-edge-secrets.sh` and
`deploy-edge.sh`. Invoke Wrangler from `packages/tableau-edge`.

**Verify.** `npx wrangler secret list --name agents-embed-tableau` lists `SPCS_BASE`, `SPCS_PAT`, `TABLEAU_SHARED_SECRET`,
`TABLEAU_AUTH_MODE` and `EDGE_SESSION_SECRET` (names only).

### I15. PAT not set / 26-character "secret"

**Symptom.** Ingress calls fail authentication, or the stored secret is only about 26 characters.

**Cause.** You captured `token_name` instead of `token_secret` from `ALTER USER ... ADD PROGRAMMATIC ACCESS TOKEN`.

**Fix.** Capture `token_secret` (typically about 223 characters) with `ROLE_RESTRICTION = 'AGENTS_TABLEAU_USER'`. Never print it.

### I17. `/api/*` 500, Cloudflare 1101

**Symptom.** Every `/api/*` call returns 500 or Cloudflare error 1101.

**Cause.** The Worker `SPCS_BASE` is a placeholder or empty.

**Fix.** Put the current `ingress_url` from `SHOW ENDPOINTS` (with `https://`) in `apps/tableau/.env` `SPCS_BASE`, then run
`set-edge-secrets.sh` and `deploy-edge.sh`.

### I-svc. Service owned by ACCOUNTADMIN

**Symptom.** Ingress RBAC misbehaves (unexpected 403s).

**Cause.** The service was created while ACCOUNTADMIN was active.

**Fix.** Recreate it as SYSADMIN. `create-dev-service.sql` starts with `USE ROLE SYSADMIN`.

## 2. After install: errors in the extension

### T-session. 401 `{"error":"Unauthorized"}` (no `code` field)

**Symptom.** `GET /api/threads` is 401 with a ~24-byte body `{"error":"Unauthorized"}`.
Either the edge refused the call (no or invalid `X-Edge-Session` with
`TABLEAU_EDGE_SESSION=required`, or a session minted under another auth mode or origin), or
the call reached the SPCS `resolveAuth` gate without a usable credential. Not 390422.

**Cause.** `local-pat` / `pat`: the Worker did not attach the shared secret
(`TABLEAU_SHARED_SECRET` or `TABLEAU_AUTH_MODE` missing on the Worker, or `secret put`
without `deploy-edge.sh`). `EDGE_SESSION_SECRET` rotated or changed between Worker
isolates (sessions no longer open; the SPA re-mints once). `snowflake-oauth`: no live sid
(popup blocked or expired).

**Fix.** `bash apps/tableau/scripts/set-edge-secrets.sh` then
`bash apps/tableau/scripts/deploy-edge.sh --public`. `snowflake-oauth`: allow popups and
sign in again.

**Verify.** Browser request to `/api/threads` is no longer that 24-byte 401.
Unauthenticated `curl` without Origin still 401 or 403 ([step 8](tableau-install.md#2-install-path-a-standalone-spcs)).

### T7. Incoming request with IP/Token is not allowed (Cloudflare)

**Symptom.** 401 `Incoming request with IP/Token <public-ip> is not allowed`.
The IP is a Cloudflare range (`104.16/13`, `172.64/13`, `162.158/15`, …), not
the SPCS NAT and not `10.x`.

**Cause.** The Worker authenticates to ingress with `SPCS_PAT`, so Snowflake
evaluates the **PAT user's** network policy against a Cloudflare egress IP. The
account policy is not the lever.

**Fix.**

```bash
bash apps/tableau/scripts/set-svc-network-policy.sh            # dry run
bash apps/tableau/scripts/set-svc-network-policy.sh --apply
```

**Verify.** Reload the extension. A laptop PAT call to the ingress is blocked
by design.

### T8. `network_policy_blocked` (SPCS → Cortex NAT)

**Symptom.** The extension banner reads "Your Snowflake account's network
policy is blocking this connection". `/api/threads` is 401 with
`code: network_policy_blocked` (Snowflake **390422**). The chat **did** reach
SPCS (not T-session).

**Cause.** The container calls Cortex from the compute-pool public NAT. A
Cloudflare-only `AGENTS_TABLEAU_INGRESS_POLICY` lets the Worker in and then
blocks that NAT. The range is region-specific; do not copy one from another
account. Do not `ALTER SECURITY INTEGRATION` for Tableau `local-pat`.

**Fix.** Read the blocked IP, check it is the compute-pool NAT, then re-apply the
user policy with its `/24`. The script prints blocked IPs as candidates but adds
them only with `--nat-cidr` or `--allow-observed`:

```sql
SELECT event_timestamp, user_name, client_ip, error_code
FROM TABLE(SNOWFLAKE.INFORMATION_SCHEMA.LOGIN_HISTORY(RESULT_LIMIT => 50))
WHERE user_name = 'AGENTS_TABLEAU_SVC' AND is_success = 'NO'
ORDER BY event_timestamp DESC;
```

```bash
bash apps/tableau/scripts/set-svc-network-policy.sh      # dry run: lists candidate /24s
bash apps/tableau/scripts/set-svc-network-policy.sh --nat-cidr <observed-prefix>/24 --apply
```

Allow the `/24`, not a single IP. Never allowlist a private `10.x`. If
`client_ip` is `10.x`, the call took `SNOWFLAKE_HOST_MODE=internal`; keep
`account` ([395090](#other-failures)).

**Verify.** Same-origin `GET /api/threads` is 200 and the thread list loads.

### T9. Sign-in 502 `invalid_client` (snowflake-oauth)

**Symptom.** The popup shows `{"error":"Token exchange failed"}` (502). The container
log has `oauth token-request failed: ... 400 invalid_client`.

**Cause.** Usually not the client credentials. Snowflake evaluates the token request
against the integration's network policy, or the account policy when the integration has
none, and reports a block as `invalid_client`. The user's own policy is not consulted, so
loosening it does not help. A VPN-only account policy that omits the SPCS egress ranges
causes this. The tell: the same request succeeds from an allowed IP, and `LOGIN_HISTORY`
shows the container's other calls arriving from `153.45.x` style egress IPs.

**Fix.** Attach a policy that allows `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()` to the
integration. Do not edit the account network policy.

```sql
ALTER SECURITY INTEGRATION <integration> SET NETWORK_POLICY = <policy>;
-- rollback: ALTER SECURITY INTEGRATION <integration> UNSET NETWORK_POLICY;
```

Full SQL in [Network policies](tableau-install.md#network-policies).

If the popup shows Snowflake's own "IP not allowed" page **before** the redirect back, the
authorize step was blocked. That is the signing-in user's policy (or the account's), not the
integration's.

**Verify.** The popup closes by itself (or shows *Signed in*), the extension loads the agent list, and
`LOGIN_HISTORY` for the user has `is_success = YES` rows with
`first_authentication_factor = OAUTH_ACCESS_TOKEN` from the egress IPs.

### T10. `network_policy_blocked` after Entra sign-in (`external-oauth`)

**Symptom.** Entra popup closes and the composer enables, then a turn shows Snowflake's
copy *Your Snowflake account's network policy is blocking this connection* (`390422`).

**Cause.** Cortex runs as the mapped Snowflake user from SPCS NAT. With no
`NETWORK_POLICY` on the External OAuth integration, Snowflake uses the **account**
policy (for example a VPN-only list). The user's own policy is not consulted.

**Fix.** Attach the same ingress policy used for snowflake-oauth (Cloudflare ranges plus
the compute-pool NAT `/24`). Do not edit the account network policy.

```sql
ALTER SECURITY INTEGRATION <external-oauth-integration> SET NETWORK_POLICY = <ingress-policy>;
-- rollback: ALTER SECURITY INTEGRATION <external-oauth-integration> UNSET NETWORK_POLICY;
```

**Verify.** `LOGIN_HISTORY` for the mapped user shows `is_success = YES` from the NAT
IPs; `CURRENT_USER()` in chat is that mapped user, not the service PAT user.

Related Entra/broker failures (popup Network on `/oauth/callback`, not the Tableau HAR):

| Symptom | Cause |
| --- | --- |
| 401 `Token validation failed` | `jwtVerify` rejected issuer, `aud`, JWKS, or missing `upn` / `preferred_username`. Align `requestedAccessTokenVersion` with `EXTERNAL_OAUTH_AUDIENCE`; add Access-token claim `upn` on the **resource** app. |
| 403 `Signed-in user does not match the Tableau user` | Token `upn` ≠ `tableauUser` from `TableauServerUsername`. |
| 400 on `POST /oauth/init` `Tableau user is required` | Extensions API has not supplied a username yet, or the body omitted `tableauUser`. |
| Poll `Unknown sid` after 401/403 | Ticket was dropped; expected. |
| Callback 500 / `ENOTFOUND login.microsoftonline.com` | EAI missing `ENTRA_EGRESS`. |

### T11. 302 from SPCS ingress

**Symptom.** Requests to the ingress are redirected (302) instead of served.

**Cause.** The edge sent `Authorization: Bearer ...`. Ingress needs the Snowflake scheme.

**Fix.** The edge must send `Authorization: Snowflake Token="<PAT>"`. Redeploy a current edge with `deploy-edge.sh`.

### T12. 403 `Insufficient privileges` at ingress

**Symptom.** The edge reaches ingress but gets 403 `Insufficient privileges`.

**Cause.** The `SPCS_PAT` user lacks the endpoint service role.

**Fix.**

```sql
GRANT SERVICE ROLE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU!ALL_ENDPOINTS_USAGE TO USER AGENTS_TABLEAU_SVC;
```

In zsh, quote SQL containing `!` in single quotes or a `<<'EOF'` heredoc.

### T13. Empty agent list

**Symptom.** The picker shows no agents, or the agent says a tool is unavailable.

**Cause.** `AGENTS_TABLEAU_USER` needs `USAGE` on the agent and its database and schema, plus `SNOWFLAKE.CORTEX_USER`. Missing tool
grants do not 500: the agent reports the tool as unavailable.

**Fix.** Grant the missing privileges to `AGENTS_TABLEAU_USER` (and, in the OAuth modes, to the signed-in user's role).

### T14. Write-back chip missing or rejected

**Symptom.** The agent proposes an action but no chip appears, or the action is refused.

**Cause.** Write-back is default-deny: the admin ceiling must set `allowWriteback` and allow that kind, and the configure dialog cannot
exceed the ceiling.

**Fix.** Set `TABLEAU_ALLOW_WRITEBACK=true` and `TABLEAU_WRITEBACK_KINDS` (Path A), or use the wizard's Admin ceiling tab (Path B). See
[tableau-install.md § 6](tableau-install.md#6-admin-ceiling). Restart the server after changes.

### T15. Stub Extensions API in production

**Symptom.** The extension never initialises in real Tableau, or behaves as if it were offline.

**Cause.** `packages/tableau/public/lib/tableau.extensions.1.17.0.js` is the local `initializeAsync` stub, not Tableau's official v1.17
bundle (about 2 MB).

**Fix.** Swap in the official bundle, rebuild the SPA (`npm run build -w packages/tableau`) and redeploy the edge.

### Other failures

| Symptom | Likely cause |
| --- | --- |
| Popup blocked | Tableau Cloud iframes need popups for `/oauth/start` |
| Popup says "Return to the app that started sign-in." and stays open | The popup lost its opener (opened from a link, or a browser policy cut it), so it did not hand back its completion code. Close it and sign in again from the extension; the held sign-in expires after 120 s |
| 401 `Token validation failed` after Entra | `aud` / token version / missing `upn` ([T10](#t10-network_policy_blocked-after-entra-sign-in-external-oauth)) |
| Composer then 390422 (`external-oauth`) | No `NETWORK_POLICY` on the External OAuth integration ([T10](#t10-network_policy_blocked-after-entra-sign-in-external-oauth)) |
| Extension blocked | Site admin has not allowlisted the edge URL with **full data** |
| Desktop zones blank; Desktop's `log.txt` has `Refused to frame … frame-ancestors` | The edge predates the Desktop exemption; redeploy it (`deploy-edge.sh`) |
| 403 `Forbidden origin` | Origin is not Tableau Cloud / localhost / `ALLOWED_ORIGIN` |
| 500 / Cloudflare 1101 | Placeholder or empty `SPCS_BASE` on the Worker |
| Key-pair JWT 401 | `sub` must be `ACCOUNT.USER` without the SHA256 fingerprint |
| `395090` | `SNOWFLAKE_HOST_MODE=internal`; use `account` |
| Sample workbook zones blank | The zones still hold the placeholder edge, or a different edge than the allowlisted one; re-run `make-workbook.sh` in step 9 with the allowlisted edge |
| Sample Commission Model empty | `06_tableau_dashboards.sql` not run; `./run-all.sh -c <conn> --only 06` |
## 3. Diagnostics (not errors)

### Reading the SPCS container log

Path A, SYSADMIN:

```bash
snow sql --role SYSADMIN -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU',0,'agents-tableau-app',400)"
```

### Checking which policy blocked a call

Use the `LOGIN_HISTORY` queries in [Network policies](tableau-install.md#network-policies) and read `client_ip`, `error_code` and
`reported_client_type`. Cloudflare ranges point at the PAT user's policy; SPCS egress or NAT ranges point at the PAT user (`local-pat`)
or the security integration (OAuth modes).

### Quick fixes

| Need | Run |
|---|---|
| Re-apply edge secrets | `bash apps/tableau/scripts/set-edge-secrets.sh` then `bash apps/tableau/scripts/deploy-edge.sh --public` |
| Check `.env` | `bash apps/tableau/scripts/validate-env.sh [--live]` (`--live` adds only the edge `/healthz`) |
| Post-deploy probe | `TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> CONN=<snow connection> bash apps/tableau/scripts/smoke-test.sh` (service `READY` needs `CONN` or `SERVICE`) |

More probes for Cortex Code operators: [`skills/tableau-deploy/references/failures.md`](../../skills/tableau-deploy/references/failures.md).
