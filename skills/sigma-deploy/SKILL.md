---
name: sigma-deploy
version: "1.0"
description: >
  Installs, deploys and troubleshoots Snowflake Agents for Sigma Computing (SPCS service,
  Cloudflare Worker edge, Sigma custom plugin). Use when the user asks to deploy, update
  or debug the Sigma plugin host. The user performs every Sigma-side step by hand.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for Sigma

Canonical runbook: [docs/sigma/sigma-install.md](../../docs/sigma/sigma-install.md). Do not invent a second one. Failure catalog: [references/failures.md](references/failures.md). Symptom-driven fixes: [docs/sigma/sigma-troubleshooting.md](../../docs/sigma/sigma-troubleshooting.md).

## Hard rules

- Live deploy and e2e touch shared Snowflake, Cloudflare and Sigma. Ask first, and say which of the three you are about to touch.
- Read only `apps/sigma/.env`. Check secrets by presence only, never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `SIGMA_SHARED_SECRET`, `EDGE_SESSION_SECRET`, `OAUTH_CLIENT_SECRET`, `OAUTH_CLIENT_PRIVATE_KEY` or any `E2E_*` credential.
- The user does every Sigma manual step: register the plugin (Administration, Custom plugins), build the workbook, run `apps/sigma/e2e/save-session.sh`. The scripts and you never modify Sigma. Print the step and wait.
- Never edit the account network policy or `ACCOUNT_VPN_POLICY_SE`. Never use `0.0.0.0/0` and never allowlist a private `10.x`. Per-user network policies stay restricted.
- Mint the service PAT with `ROLE_RESTRICTION = 'AGENTS_SIGMA_USER'`. The service owner is SYSADMIN, not ACCOUNTADMIN. Containers run as `node`.
- `set-svc-network-policy.sh` is a dry run until `--apply`. Review the plan first.
- Do not touch the `snowflake-cowork` plugin, Teams, Tableau or Power BI objects, or Cortex agents.
- After any `wrangler secret put`, redeploy the Worker. A 404 on `/session/*` means no edge is in front of the service.
- Scripts are not executable: run them with `bash`. `snow -c <conn>` goes after the subcommand. In zsh, quote `!`.
- Phase 0 gate: if popups and the `target=_blank` fallback both fail in Sigma, stop and ask before changing the default auth mode (`snowflake-oauth`).

## Steps

1. Preflight: `bash apps/sigma/scripts/validate-env.sh` (add `--live` only with the user's go-ahead). `sync-env.sh --check` lists unset keys by name.
2. First install: review then run `bootstrap-dev-spcs.sql` (ACCOUNTADMIN for account objects), `fill-dev-secrets.sh`, mint the PAT (capture `token_secret` straight into `.env`), `push-dev-image.sh`, `create-dev-service.sql`, then grant `AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA!ALL_ENDPOINTS_USAGE` to `AGENTS_SIGMA_SVC`. Copy the `ingress_url` into `SPCS_BASE`. Run SQL files with `snow sql -c <conn> --enable-templating none -f <file>`.
3. Network: `bash apps/sigma/scripts/set-svc-network-policy.sh` (dry run), then `--apply` once the plan is right (`--nat-cidr` and `--replace` are the other options). Rollback for the OAuth integration is `ALTER SECURITY INTEGRATION ... UNSET NETWORK_POLICY`.
4. Update an existing service: `bash apps/sigma/scripts/deploy-spcs.sh [--no-build] [-c <conn>] [--skip-validate]`. Needs Docker. It pushes a digest-pinned image, runs `ALTER SERVICE`, waits for READY and runs `smoke-test.sh` unless `SKIP_SMOKE=1`. It does not change `SIGMA_AUTH_MODE`: the first boot is `local-pat`, so roll the real mode once with a production spec (install doc section 2) and check the logs for `[snowflake-oauth]`.
5. Edge: `bash apps/sigma/scripts/set-edge-secrets.sh [--create]` then `bash apps/sigma/scripts/deploy-edge.sh --public [--create] [--no-build]`. The Worker is `agents-embed-sigma` (`EDGE_WORKER_NAME`); `pages.dev` hosts are rejected. For `NETWORK_MODE=hybrid|privatelink` use `--privatelink`; it needs a real `SPCS_VPC_SERVICE_ID` in `apps/sigma/.env` and deploys from a temp config. Put the edge URL in `SIGMA_EDGE_URL` and `OAUTH_REDIRECT_URI` (`<edge>/oauth/callback`).
6. Hand the user the manual Sigma steps from install doc section 3 (plugin name `snowflake-agents-dev`, Production URL = `SIGMA_EDGE_URL`, Development URL `http://localhost:5173`, Superstore workbook with a table, `Region`, `Min Sales`, a date-range control and the plugin). Wait for them to report back.
7. Verify: `SIGMA_EDGE_URL=https://<edge host> CONN=<snow connection> bash apps/sigma/scripts/smoke-test.sh` (read-only; service `READY` is checked only with `CONN` or `SERVICE` set; it waits up to `SMOKE_WAIT_S`, default 120, for the edge; the session probes use the first `ALLOWED_ORIGIN`, or `ALLOWED_ORIGIN_PROBE`). Then ask the user to open the workbook.
8. Rotate the service-mode shared secret: `bash apps/sigma/scripts/rotate-secret.sh --shared [-c <conn>] [--no-edge]`. This updates `.env`, the SPCS secret and the Worker. Then roll the service (`deploy-spcs.sh --no-build`) and redeploy the Worker so that both sides hold the new value. Rotating `EDGE_SESSION_SECRET` (blank it and re-run `set-edge-secrets.sh`) signs every user out.

E2E suites, the saved Sigma session and docs screenshots: [sigma-e2e](../sigma-e2e/SKILL.md).

## Verify

| Check | Expected |
|---|---|
| `GET /healthz` on edge | 200, body `ok` |
| `GET /` | 200 (SPA) |
| Unauthenticated `/api/agents` | 401 or 403 (401 from the Sigma origin: the edge session is required by default) |
| Forged `X-Edge-Session` | 401 (403 with no `Origin`) |
| `/session/service` with no `Origin` | 403 (409 when the auth mode is not a service mode) |
| `/api/agents` with a foreign `Origin` | 403 |
| `/api/token` | 404 |
| `Content-Security-Policy` | has `frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com`, no localhost |
| `/oauth/start?ticket=bad` | 400 |
| `/session/service` with `Origin: null` (service modes) | 403 `Forbidden origin` |
| Service | `READY` |
| Logs | `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA',0,'agents-sigma-app',400)` shows no auth errors |

The user-level network-policy check runs only when `E2E_SERVICE_USER` is set. The Entra v2 and `upn` check runs only for `external-oauth` with `az` signed in.

## Self-hosted edge

Use [sigma-deploy-edge-node](../sigma-deploy-edge-node/SKILL.md).

## Tear down

Only if the user asks. Use [sigma-teardown](../sigma-teardown/SKILL.md).
