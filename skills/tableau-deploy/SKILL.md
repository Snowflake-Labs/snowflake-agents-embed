---
name: tableau-deploy
version: "1.0"
description: >
  Deploys and troubleshoots Snowflake Agents for Tableau (Unofficial) (standalone SPCS
  Path A or Native App Path B, Cloudflare Worker or self-hosted Node edge, Snowflake
  OAuth PKCE, TREX sideload). Use when the user asks to install, deploy, sideload, or
  debug the Tableau dashboard extension, /oauth/*, SPCS ingress, or write-back.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Tableau deploy and troubleshoot

Hands-on operator for Tableau installs, on either SPCS path:

- **Path A: standalone SPCS**, no Native App. This is the main body of `docs/tableau/tableau-install.md`.
- **Path B: Native App** (`apps/tableau/native-app/`).

Canonical docs (do not invent a second runbook):

- [docs/install-guide.md](../../docs/install-guide.md)
- [docs/tableau/tableau-install.md](../../docs/tableau/tableau-install.md)
- [docs/tableau/tableau-native-app.md](../../docs/tableau/tableau-native-app.md)
- [docs/tableau/tableau-private-connectivity.md](../../docs/tableau/tableau-private-connectivity.md)
- [docs/authentication-patterns.md](../../docs/authentication-patterns.md)

If a step fails, open [references/failures.md](references/failures.md) and run the matching probe.

## Hard rules

- Confirm with the user before: image push, `CREATE SERVICE` / `ALTER SERVICE`, `set-edge-secrets.sh`, `deploy-edge.sh` (`wrangler deploy`), `snow app teardown`, DROP of `AGENTS_TABLEAU_*`.
- Read `apps/tableau/.env` to check which keys exist. **Never print** PATs, `TABLEAU_SHARED_SECRET`, OAuth private keys, or wrangler secret values.
- Before any state-changing Snowflake SQL, run `SELECT CURRENT_ACCOUNT_NAME()` and confirm it is the account hosting `AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU`. The PAT in `SPCS_PAT` must come from that same account.
- Network policy, security integration, user and grant changes are account-level. Show the SQL and its rollback, back up the current value, and wait for approval. Never edit the account network policy. Each hop uses a different policy: see [docs/tableau/tableau-install.md § Network policies](../../docs/tableau/tableau-install.md#network-policies).
- Path A image repo is `IMAGE_REPO`, not `NA_IMAGE_REPO`. Service owner is **SYSADMIN**, not ACCOUNTADMIN.
- Key-pair JWT: `iss` is `ACCOUNT.USER.SHA256:<fp>`, `sub` is `ACCOUNT.USER`.
- Ingress auth is `Authorization: Snowflake Token="<PAT>"`. On `/api` the browser sends only `X-Edge-Session`, minted at `POST /session/oauth` (OAuth modes, from the sid) or `POST /session/service` (service modes, origin-bound). The edge forwards the sid as `X-User-Access-Token` and adds `X-Agents-Session` from `TABLEAU_SHARED_SECRET`; client values of either are dropped.
- Official `packages/tableau/public/lib/tableau.extensions.1.17.0.js` is Tableau’s v1.17 bundle, not a local stub.
- `snow -c <conn>` goes **after** the subcommand. Scripts under `apps/tableau/scripts/` are not executable; invoke with `bash`.
- Verify by response body, not HTTP status alone. Unauthenticated `/api/agents` may be 401 or 403.

## 1. Detect intent

- **Fresh install** — no `AGENTS_TABLEAU` service, or the user said install/deploy from scratch.
- **Already failing** — skip to [references/failures.md](references/failures.md) unless they also want a full redeploy.
- **Roll existing Path A** — `deploy-spcs.sh` (server) and/or `deploy-edge.sh` (SPA + Worker). `deploy-spcs.sh --respec` when the `.env` auth mode, OAuth keys or ceiling changed (and to move a service that still runs `local-pat`). Never `--create` an existing service.

Ask which path: **Path A** (standalone `AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU`) or **Path B** (Native App). If the account already has `AGENTS_TABLEAU_APP`, Path A EAI ownership can collide — tear down Path B first.

## 2. Preflight

From the repo root:

```bash
test -f apps/tableau/.env || cp apps/tableau/.env.example apps/tableau/.env
npm install
command -v snow && command -v docker
docker info >/dev/null 2>&1 || echo "Docker daemon is down: open -a Docker"
snow sql -q "SELECT CURRENT_USER(), CURRENT_ACCOUNT_NAME(), CURRENT_ROLE()"
cd packages/tableau-edge && npx wrangler whoami
```

Required `apps/tableau/.env` keys (presence only; do not echo values):

`SNOWFLAKE_ACCOUNT`, `TABLEAU_AUTH_MODE`, `TABLEAU_SHARED_SECRET`, `DEFAULT_AGENT_FQN`, and
`TAB_BASE_HOST` or `TAB_BASE_URL` (the edge host, known before the Worker exists). The scripts write
`SPCS_PAT` (`mint-svc-pat.sh`; also `SNOWFLAKE_PAT` in `pat`), `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`,
`OAUTH_REDIRECT_URI`, `OAUTH_ROLE` (`create-oauth-integration.sh`) and `SPCS_BASE` (`deploy-spcs.sh --create`).
`OAUTH_CLIENT_PRIVATE_KEY` is the RS256 alternative to the client secret (the secret wins when both are set).
`external-oauth` also needs `EXTERNAL_OAUTH_ISSUER`, `EXTERNAL_OAUTH_CLIENT_ID`,
`EXTERNAL_OAUTH_AUDIENCE`, and `OAUTH_REDIRECT_URI` (iframe `/oauth/callback`).
`TABLEAU_SHARED_SECRET` must be ≥ 32 characters when `SNOWFLAKE_PAT` is set. `EDGE_SESSION_SECRET` (≥ 32) is generated by `set-edge-secrets.sh` if empty; keep it, since rotating it signs everyone out. `TABLEAU_EDGE_SESSION` is `optional` (default) or `required`; flip to `required` only per the rollout in [docs/tableau/tableau-install.md](../../docs/tableau/tableau-install.md#edge-session).

`SNOWFLAKE_ACCOUNT` is the org-account form with hyphens (`myorg-myaccount`),
not the locator. `NETWORK_MODE` is `public` (default), `hybrid`, or `privatelink`.

## 3. Path A: standalone SPCS

Full detail: [docs/tableau/tableau-install.md § 2](../../docs/tableau/tableau-install.md#2-install-path-a-standalone-spcs). Run in order; confirm before each state-changing step.

Every script below plans (or dry-runs) without `--apply`; show the plan, then apply after approval.

1. `snow sql --enable-templating none -f apps/tableau/scripts/bootstrap-dev-spcs.sql` (ACCOUNTADMIN). Grant `USAGE ON AGENT` (and its database and schema) to `AGENTS_TABLEAU_USER`.
2. `bash apps/tableau/scripts/set-svc-network-policy.sh`, then `--apply`: `AGENTS_TABLEAU_INGRESS_POLICY` (Cloudflare IPv4) on `AGENTS_TABLEAU_SVC`, never `SNOWFLAKE_USER`. Do not edit the account policy. The pool NAT `/24` is added later with `--nat-cidr` ([docs/spcs-nat.md](../../docs/spcs-nat.md)).
3. `bash apps/tableau/scripts/mint-svc-pat.sh`, then `--apply`: `AGENTS_TABLEAU_INGRESS_PAT` with `ROLE_RESTRICTION = 'AGENTS_TABLEAU_USER'`, saved as `SPCS_PAT` (and `SNOWFLAKE_PAT` in `pat`). `--replace` to re-mint.
4. **`snowflake-oauth` only:** `bash apps/tableau/scripts/create-oauth-integration.sh` (prints the SQL), then `--apply`. Creates `AGENTS_TABLEAU_OAUTH` (redirect `<edge>/oauth/callback`, `PRE_AUTHORIZED_ROLES_LIST = ('AGENTS_TABLEAU_USER')`, `BLOCKED_ROLES_LIST`, `NETWORK_POLICY = AGENTS_TABLEAU_INGRESS_POLICY`) and saves the client id and secret to `.env`. An existing integration needs `--replace` (new credentials, every user signs in again).
   - **`external-oauth` only:** confirm `AGENTS_TABLEAU_EAI` includes `ENTRA_EGRESS` (`login.microsoftonline.com:443`, `login.microsoft.com:443`, `sts.windows.net:443`). Present `ALTER SECURITY INTEGRATION <external-oauth-integration> SET NETWORK_POLICY = AGENTS_TABLEAU_INGRESS_POLICY` and stop for approval. Cortex as the mapped user uses the **integration** policy, else the account policy (T10). Never edit the account policy.
5. `bash apps/tableau/scripts/fill-dev-secrets.sh` (after every secret change in `.env`).
6. `bash apps/tableau/scripts/deploy-spcs.sh --create`: validates (`VALIDATE_FOR=spcs-create`), renders `service_spec.yml` for `TABLEAU_AUTH_MODE`, checks the mounted secrets exist, builds and pushes, `CREATE SERVICE` as SYSADMIN on the pushed digest, grants the endpoint role, and saves the ingress URL as `SPCS_BASE` (an older value from a dropped service is replaced). The smoke test is skipped until the Worker exists.
7. `bash apps/tableau/scripts/deploy-edge.sh --create --public` (creates the Worker and builds the SPA), then `bash apps/tableau/scripts/set-edge-secrets.sh` (needs `SPCS_BASE` and the Worker), then `bash apps/tableau/scripts/deploy-edge.sh --no-build --public`.
8. `node packages/tableau/scripts/generate-trex.mjs https://<TAB_BASE_HOST>`. User allowlists that URL on the Tableau site with **full data** and allows popups.
9. `TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> CONN=<snow connection> bash apps/tableau/scripts/smoke-test.sh`. Service `READY` is checked only with `CONN` or `SERVICE` set; it waits up to `SMOKE_WAIT_S` (default 120) for the edge first.
10. After the first chat turn in `pat` or `keypair-service` (or a `snowflake-oauth` sign-in that fails with `invalid_client`), find the pool NAT `/24` ([docs/spcs-nat.md](../../docs/spcs-nat.md)) and re-run `set-svc-network-policy.sh --nat-cidr <prefix>/24`, then `--apply`.

Production `TABLEAU_AUTH_MODE=snowflake-oauth`. `deploy-spcs.sh` never renders `local-pat`; `pat` needs `ALLOW_INSECURE_AUTH_MODE=1`; `keypair-service` needs `TABLEAU_ALLOW_KEYPAIR=1`.

Worker name is `agents-embed-tableau` (`packages/tableau-edge/wrangler.jsonc`). Tableau iframe Origin is `https://*.online.tableau.com`. After any `SPCS_BASE` / `SPCS_PAT` change, re-run `set-edge-secrets.sh` then `deploy-edge.sh` (`secret put` alone leaves warm isolates).

To roll an existing service: `bash apps/tableau/scripts/deploy-spcs.sh` (re-pins digest; warns when the live auth mode differs from `.env`). To apply a `.env` auth-mode, OAuth or ceiling change, or to leave `local-pat`: `fill-dev-secrets.sh`, then `deploy-spcs.sh --respec`. `create-dev-service.sql` is a `local-pat` reference only.

## 4. Path B: Native App

Provider: `NA_IMAGE_REPO` (not IMAGE_REPO), `docker build --platform linux/amd64 -f apps/tableau/Dockerfile`, push `:latest` to `/agents_tableau_app_db/public/na_image_repo/agents-tableau-app:latest`, then from `apps/tableau/native-app` run `snow app deploy`, `snow app version create v1 --force` and `snow app run --version v1` (`scripts/native-app-release.sh` accepts only `teams`; see TBN1 in `docs/tableau/tableau-native-app.md`).

Consumer skips the image push. Grants: `CREATE COMPUTE POOL`, `BIND SERVICE ENDPOINT`, `CREATE EXTERNAL ACCESS INTEGRATION`, `CREATE SECURITY INTEGRATION`, `SNOWFLAKE.CORTEX_USER`. Wizard admin ceiling (`allowSummaryData`, `maxSummaryRows`, `allowWriteback`, write-back kinds) is the hard cap the dashboard author cannot exceed.

## 5. Cloudflare Worker

Run Wrangler from `packages/tableau-edge`. Public deploy: `bash apps/tableau/scripts/deploy-edge.sh --public`. PrivateLink: `--privatelink` (`SPCS_UPSTREAM=vpc`, `SPCS_VPC` binding; refuse while `REPLACE_WITH_VPC_SERVICE_ID` is present).

Secrets: `SPCS_BASE`, `SPCS_PAT`, `TABLEAU_SHARED_SECRET`, `TABLEAU_AUTH_MODE`, `EDGE_SESSION_SECRET`, `TABLEAU_EDGE_SESSION` via `set-edge-secrets.sh`. The SPA build holds no secret; the edge attaches every credential. Optional `ALLOWED_ORIGIN` / `TABLEAU_FRAME_ANCESTORS` for Tableau Server hosts that are not `*.online.tableau.com`.

Logs: `cd packages/tableau-edge && npx wrangler tail agents-embed-tableau`. Secret names (never values): `npx wrangler secret list --name agents-embed-tableau`.

## 6. Verify

```bash
TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> CONN=<snow connection> bash apps/tableau/scripts/smoke-test.sh
```

`validate-env.sh --live` curls the edge `/healthz` and runs read-only Snowflake checks: account, agent `USAGE` and endpoint role on `AGENTS_TABLEAU_USER`, no secret grants, a user policy on `AGENTS_TABLEAU_SVC`, service `READY`.

Then the user loads the extension in Tableau: OAuth popup completes, agent list loads, a turn streams. Write-back only if the admin ceiling allows it.

| Result | Next |
| --- | --- |
| `/healthz` 200, `/api/agents` 401 or 403 | Edge up. Continue in Tableau. |
| 403 `Forbidden origin` | Origin is not Tableau / localhost / `ALLOWED_ORIGIN`. |
| 401 on `/api/*` from the extension | No or stale `X-Edge-Session` (the SPA re-mints once), shared secret missing on the edge, or expired OAuth sid. |
| Extension blocked in Tableau | Site allowlist + **full data**. |
| Popup blocked | Allow popups for the edge origin. |
| IP/Token … is not allowed | PAT user policy vs Cloudflare. `set-svc-network-policy.sh --apply`. |
| `network_policy_blocked` / 390422 on `/api/threads` | Compute-pool NAT `/24` missing from the PAT user policy (`pat`, `keypair-service`). Find it ([docs/spcs-nat.md](../../docs/spcs-nat.md)), then `set-svc-network-policy.sh --nat-cidr <prefix>/24 --apply`. |
| Composer then 390422 after Entra (`external-oauth`) | No `NETWORK_POLICY` on the External OAuth integration. Same SQL as step 4 / T10. Do not edit the account policy. |
| Popup 401 `Token validation failed` | Entra `aud` / `requestedAccessTokenVersion` vs `EXTERNAL_OAUTH_AUDIENCE`, or missing Access-token `upn` on the **resource** app. |
| `POST /oauth/init` 400 `Tableau user is required` | `tableauUser` missing (Extensions API not ready). |
| Callback 500 `ENOTFOUND login.microsoftonline.com` | EAI missing `ENTRA_EGRESS`. |
| Popup `502 Token exchange failed`, log `invalid_client` | `snowflake-oauth`: the integration's policy does not allow the pool NAT (the user's policy is ignored). Add the `/24` to `AGENTS_TABLEAU_INGRESS_POLICY` (step 10). See failures.md. |
| Popup shows Snowflake "IP not allowed" before redirecting | The signing-in user's (or account) policy blocks the browser IP at `/oauth/authorize`. |
| 500 / Cloudflare 1101 | Empty or placeholder `SPCS_BASE` (`deploy-spcs.sh --create` saves it). |
| `deploy-spcs.sh` refuses before the build | Missing secret (`fill-dev-secrets.sh`), `local-pat`, or an existing service with `--create`. See I18 in the troubleshooting guide. |
| Key-pair 401 | JWT `sub` must not include `SHA256:<fp>`. |
| `395090` | `SNOWFLAKE_HOST_MODE=internal`; use `account`. |
| Anything else | [references/failures.md](references/failures.md) |

Container log (Path A):

```bash
snow sql --role SYSADMIN -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU',0,'agents-tableau-app',400)"
```

HAR profiling: method, path, status, error strings and header **presence** only. Never values. Delete the HAR afterwards.

## Tear down

Only if the user asks. Use the [tableau-teardown](../tableau-teardown/SKILL.md) skill (run stacks: `apps/tableau/scripts/teardown.sh <mode> plan|down --run <id>`; long-lived install: its runbook, which detaches policies with `--drop-ingress-policy` and backs up `AGENTS_TABLEAU_USER` with `scripts/role-grants.sh save` before the role is dropped). Keep Teams objects, Cortex agents, and `apps/tableau/.env`. Path B: `snow app teardown` from `apps/tableau/native-app` after confirmation.
