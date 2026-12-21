# Tableau failure catalog

Customer-safe probes. Do not print secret values. After any `set-edge-secrets.sh`, run `deploy-edge.sh` — `secret put` alone leaves warm isolates.

Source: [docs/tableau/tableau-troubleshooting.md](../../../docs/tableau/tableau-troubleshooting.md). Worker: `agents-embed-tableau`. Invoke Wrangler from `packages/tableau-edge`.

---

## Setup / deploy

### I3 — Docker daemon down

Probe: `docker info >/dev/null 2>&1 && echo up || echo down`. Fix: `open -a Docker`, wait, re-run `push-dev-image.sh` / `deploy-spcs.sh`.

### I4 — IMAGE_REPO vs NA_IMAGE_REPO

Path A uses `AGENTS_TABLEAU_APP_DB.PUBLIC.IMAGE_REPO`. Path B uses `NA_IMAGE_REPO`. Probe: `snow sql -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_TABLEAU_APP_DB.PUBLIC"`. Use `repository_url` with no scheme and no trailing `/agents-tableau-app`.

### I14 — wrangler workers.dev subdomain or Worker name

Symptoms: subdomain not registered; secrets on a different Worker; `/api/*` 500 `Edge misconfigured`. Fix: register the workers.dev subdomain once; keep Worker name `agents-embed-tableau`; re-run `set-edge-secrets.sh` then `deploy-edge.sh`. Verify: `npx wrangler secret list --name agents-embed-tableau` lists `SPCS_BASE`, `SPCS_PAT`, `TABLEAU_SHARED_SECRET`, `TABLEAU_AUTH_MODE` and `EDGE_SESSION_SECRET` (names only).

### I15 — PAT not set / 26-character “secret”

`ALTER USER … ADD PROGRAMMATIC ACCESS TOKEN` returns `token_name` and `token_secret`; only `token_secret` (typically ~223 chars) works. `bash apps/tableau/scripts/mint-svc-pat.sh --replace --apply` re-mints `AGENTS_TABLEAU_INGRESS_PAT` (`ROLE_RESTRICTION = 'AGENTS_TABLEAU_USER'`) and saves the secret as `SPCS_PAT` without printing it; then `set-edge-secrets.sh` and `deploy-edge.sh --no-build`.

### I17 — `/api/*` 500, Cloudflare 1101

Placeholder or empty Worker `SPCS_BASE`. `deploy-spcs.sh --create` saves the ingress URL; for a service created another way put the `SHOW ENDPOINTS` `ingress_url` (with `https://`) in `apps/tableau/.env` `SPCS_BASE`. Then `set-edge-secrets.sh` (it refuses an empty `SPCS_BASE`) and `deploy-edge.sh --no-build`.

### Service owned by ACCOUNTADMIN

Ingress RBAC misbehaves. Drop it and recreate it with `deploy-spcs.sh --create`, which runs `CREATE SERVICE` as SYSADMIN.

### `deploy-spcs.sh` refuses before the build

`… mounts secrets that do not exist`: run `fill-dev-secrets.sh`. `local-pat … never rendered`: set a production mode in `.env`. `already exists`: drop `--create` (roll) or use `--respec`. `SPCS_BASE … is …, not the new ingress`: the service is created; `--update-env` only if the old value is stale. A plain roll that warns the live mode differs from `.env`: `deploy-spcs.sh --respec`.

---

## Runtime (extension loaded)

### Popup blocked

Tableau Cloud iframes require the OAuth popup (`/oauth/start`). Allow popups for `https://<TAB_BASE_HOST>`.

### 401 on `/api/*`

No valid `X-Edge-Session`, missing `X-Agents-Session` (`TABLEAU_SHARED_SECRET`, ≥ 32 chars) or expired OAuth sid. The SPA never sends the shared secret: in `local-pat` / `pat` / `keypair-service` the Worker must have `TABLEAU_SHARED_SECRET`, `TABLEAU_AUTH_MODE` and `EDGE_SESSION_SECRET` (`set-edge-secrets.sh` then `deploy-edge.sh`). With `TABLEAU_EDGE_SESSION=required` a pre-session SPA build gets 401 on every call: redeploy the SPA or set it back to `optional`. `POST /session/*` 403 is an `Origin` outside `ALLOWED_ORIGIN` (or `null`); 409 is the other auth mode's route. In `snowflake-oauth`, reload so `/oauth/start` runs again.

### Extension blocked / blank

Site admin has not allowlisted the edge URL with **full data**. Regenerated `.trex` must match `TAB_BASE_HOST` (`node packages/tableau/scripts/generate-trex.mjs https://<host>`).

### 403 `Forbidden origin`

Tableau iframe Origin must be `https://*.online.tableau.com`, localhost, or `ALLOWED_ORIGIN`. Desktop/Server hosts that are not Tableau Cloud need `ALLOWED_ORIGIN` on the Worker.

### Key-pair JWT 401

`iss` = `ACCOUNT.USER.SHA256:<fp>`, `sub` = `ACCOUNT.USER` (no fingerprint on `sub`). Account identifier in the JWT is the locator (`CS83279`) or hyphenated org-account, not `locator.region.cloud`.

### `395090`

`SNOWFLAKE_HOST_MODE=internal` rejects forwarded user tokens. Keep `account`.

### 302 from SPCS ingress

Edge must send `Authorization: Snowflake Token="<PAT>"`, not `Bearer`.

### Incoming request with IP/Token … is not allowed (Cloudflare)

The Worker authenticates to ingress with `SPCS_PAT`, so Snowflake evaluates the **PAT user's** network policy against a Cloudflare IP (`104.16/13`, `172.64/13`, `162.158/15`, …). Do not edit `ACCOUNT_VPN_POLICY_SE` or the account policy.

```bash
bash apps/tableau/scripts/set-svc-network-policy.sh            # dry run
bash apps/tableau/scripts/set-svc-network-policy.sh --apply
```

Creates `AGENTS_TABLEAU_INGRESS_POLICY` from https://www.cloudflare.com/ips-v4 **plus** the compute-pool public NAT `/24` you pass with `--nat-cidr` (find it from the 390422 rows and the service log: [docs/spcs-nat.md](../../../docs/spcs-nat.md)). Cloudflare-only lists let the Worker in and then block SPCS → Cortex. Attaches to `AGENTS_TABLEAU_SVC` (never `SNOWFLAKE_USER`; `--user` must be an `AGENTS_TABLEAU_*` user). Leaves a different user-level policy alone unless `--replace`. Do not edit the account policy. Reload the extension; a laptop PAT call is then blocked by design.

### `network_policy_blocked` (390422)

`pat`/`keypair-service`: the container calls Cortex as the PAT user from the compute-pool public NAT, which the PAT user's policy does not list. Read the NAT from `LOGIN_HISTORY` (`error_code = 390422`, `client_ip`; [docs/spcs-nat.md](../../../docs/spcs-nat.md)) and re-run `set-svc-network-policy.sh --nat-cidr <a.b.c.0/24> --apply`. Allow the `/24`, not one IP. See [Network policies](../../../docs/tableau/tableau-install.md#network-policies) (T8).

`external-oauth`: Entra sign-in succeeds, then a turn shows *Your Snowflake account's network policy is blocking this connection*. Cortex runs as the **mapped** user from SPCS NAT. With no `NETWORK_POLICY` on the External OAuth integration, Snowflake uses the **account** policy. `LOGIN_HISTORY` for that mapped user: `SQL_API`, `390422`, `153.45.x`-style `client_ip`. Attach the ingress policy to the **integration** (T10). Do not edit the account policy; loosening the mapped user's policy does not help.

```sql
ALTER SECURITY INTEGRATION <external-oauth-integration> SET NETWORK_POLICY = <ingress-policy>;
-- rollback: ALTER SECURITY INTEGRATION <external-oauth-integration> UNSET NETWORK_POLICY;
```

### 401 `Token validation failed` (`external-oauth`)

Popup `/oauth/callback` 401 after TAP. Token **exchange** succeeded; `jwtVerify` failed (issuer, `aud`, JWKS) or the access token has no `upn` / `preferred_username`. Align Entra `requestedAccessTokenVersion` with `EXTERNAL_OAUTH_AUDIENCE` (version 1 → `api://…`; version 2 → resource GUID — list both on audience if you keep v2). Add Access-token optional claim `upn` on the **Snowflake resource** app, not only the client. Poll then 404 `Unknown sid` is expected.

### `POST /oauth/init` 400 `Tableau user is required`

`external-oauth` requires `tableauUser`. Wait for the Extensions API, or (matrix only) intercept the init body in the **iframe**. Tableau `TableauServerUsername` must equal Entra `upn` and Snowflake `LOGIN_NAME` in production.

### Callback 500 / `ENOTFOUND login.microsoftonline.com`

EAI missing `ENTRA_EGRESS` (`login.microsoftonline.com:443`, `login.microsoft.com:443`, `sts.windows.net:443`). Bootstrap now creates the rule; `ALTER EXTERNAL ACCESS INTEGRATION AGENTS_TABLEAU_EAI SET ALLOWED_NETWORK_RULES = (… SF_EGRESS, … ENTRA_EGRESS)`. Bounce the service after.

### Sign-in 502 `invalid_client` (snowflake-oauth)

Popup shows `Token exchange failed`; container log shows `oauth token-request failed: … 401 invalid_client`. When the client secret or key is correct, this is a network-policy block: Snowflake checks the **security integration's** policy (else the account's) against the SPCS egress, never the user's.

```sql
USE DATABASE AGENTS_TABLEAU_APP_DB;
SELECT event_timestamp, client_ip, reported_client_type, first_authentication_factor, is_success, error_code, error_message
FROM TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY_BY_USER(USER_NAME => '<user>', TIME_RANGE_START => DATEADD('day', -6, CURRENT_TIMESTAMP()), RESULT_LIMIT => 200))
ORDER BY event_timestamp DESC;
DESCRIBE SECURITY INTEGRATION <integration>;   -- NETWORK_POLICY row
```

Fix: `create-oauth-integration.sh` attaches `AGENTS_TABLEAU_INGRESS_POLICY` to `AGENTS_TABLEAU_OAUTH`, so add the pool NAT `/24` to it (`set-svc-network-policy.sh --nat-cidr <prefix>/24 --apply`, [docs/spcs-nat.md](../../../docs/spcs-nat.md)). For an integration made by hand (account-level: show it with the rollback and wait for approval):

```sql
SELECT SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES();
CREATE NETWORK POLICY <policy> ALLOWED_IP_LIST = ('<egress-cidr>', ...);
ALTER SECURITY INTEGRATION <integration> SET NETWORK_POLICY = <policy>;
-- rollback: ALTER SECURITY INTEGRATION <integration> UNSET NETWORK_POLICY; DROP NETWORK POLICY <policy>;
```

If the popup shows Snowflake's "IP not allowed" page before redirecting, the browser IP is blocked by the signing-in user's policy instead. See [Network policies](../../../docs/tableau/tableau-install.md#network-policies) (T9).

### 403 `Insufficient privileges` at ingress

`SPCS_PAT` user missing `ALL_ENDPOINTS_USAGE` on the service (`GRANT SERVICE ROLE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU!ALL_ENDPOINTS_USAGE TO USER AGENTS_TABLEAU_SVC`).

### Empty agent list

`AGENTS_TABLEAU_USER` needs `USAGE` on the agent (and its database/schema) plus `SNOWFLAKE.CORTEX_USER`. Missing tool grants do not 500: the agent says the tool is unavailable.

### Write-back chip missing / rejected

Admin ceiling (`TABLEAU_ADMIN_CEILING` / wizard) must allow `allowWriteback` and that kind. The configure dialog cannot exceed the ceiling.

### Stub Extensions API in production

`packages/tableau/public/lib/tableau.extensions.1.17.0.js` must be Tableau’s official v1.17 webpack bundle (~2 MB), not the local `initializeAsync` stub. Rebuild the SPA after swapping.
