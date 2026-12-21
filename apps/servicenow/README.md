# Snowflake Agents for ServiceNow (Unofficial)

Cortex agent chat inside ServiceNow: Workspaces (Service Operations Workspace sidebar or record page, through UI Builder's
iFrame component) and Employee Center / Service Portal (the Snowflake Agents Chat widget). The chat gets the current
record as context and, when an admin allows it, opens records and lists, adds work notes and comments, updates allow-listed
fields and creates allow-listed records.

See [docs/servicenow/servicenow-install.md](../../docs/servicenow/servicenow-install.md) for install, auth modes, the edge
session, network policies and the write-back ceilings, and
[docs/servicenow/servicenow-troubleshooting.md](../../docs/servicenow/servicenow-troubleshooting.md) for errors. There is
no Native App for ServiceNow: install is SPCS + edge + the scoped app.

Local development:

```bash
npm run dev:servicenow
```

The chat SPA is `packages/servicenow` (served by the edge at `/embed/`); the SPCS backend is `packages/servicenow-server`;
the Cloudflare Worker / Node edge is `packages/servicenow-edge`. The instance side is the scoped app in `sn-app/`.

## Layout

| Path | Purpose |
|---|---|
| `sn-app/` | ServiceNow SDK (Fluent) scoped app: bridge UI page, portal widget, Scripted REST API, JWT signing, write-back, action log, ATF suite. Placeholder scope `x_sfagents`; `deploy-sn.sh` renders the real scope into a temp copy |
| `Dockerfile`, `service_spec.yml` | SPCS server image and service spec (write-back off until `.env` turns it on) |
| `edge.Dockerfile` | Self-hosted Node edge image (serves `/embed/`) |
| `scripts/` | Install, deploy, secrets, signing key, ATF, network policy, smoke test, PDI keep-alive and teardown |
| `scripts/tests/dry-run.sh` | Offline check of the scripts against stubbed `snow`/`curl`/`wrangler`, plus a real `now-sdk build` of a rendered copy (runs in CI) |
| `e2e/` | Playwright suites and the deploy/use/teardown run cycle |

## Scripts (`apps/servicenow/scripts/`)

All read only `apps/servicenow/.env` (copy `.env.example`; its commented sections at the end cover local dev and the
self-hosted Node edge). They fail loudly, never print a secret and never modify an existing resource without an explicit
flag. Instance calls use the OAuth client (`SERVICENOW_OAUTH_CLIENT_ID/SECRET`, client credentials); basic auth is only a
fallback, because new instances block it on the REST API.

| Script | What it does |
|---|---|
| `bootstrap-snowflake.sql` | Path A bootstrap: database, image repo, pool, network rule, EAI, secrets, role, service user; commented External OAuth and Snowflake OAuth integrations. Idempotent |
| `validate-env.sh [--live] [-c <conn>]` | Read-only `.env` check; `--live` also probes the edge, the service and the instance, and checks the Snowflake grants and the service user's policy |
| `mint-svc-pat.sh [--apply] [--replace] [--days N] [-c <conn>]` | Mint `AGENTS_SN_EDGE` on `AGENTS_SN_SVC` (`ROLE_RESTRICTION = AGENTS_SN_USER`) and save it as `SPCS_PAT`. Plan by default; `--replace` re-mints |
| `fill-secrets.sh [--apply] [--restart] [-c <conn>]` | Write the container's Snowflake secrets from `.env`. Dry run by default; never echoes values |
| `deploy-spcs.sh [--create] [--update-env] [--no-build] [-c <conn>]` | Build, push and roll the service onto the new image digest; `--create` renders `service_spec.yml`, creates it, writes `SPCS_BASE` and skips the smoke test until the edge exists |
| `set-edge-secrets.sh [--create] [--public\|--hybrid\|--privatelink]` | Push the Worker secrets; generates `EDGE_SESSION_SECRET` if absent |
| `deploy-edge.sh [--create] [--no-build] [--public\|--hybrid\|--privatelink]` | Build the SPA, assemble `/embed/` into the edge assets and deploy the Worker per `NETWORK_MODE` |
| `deploy-sn.sh [--create\|--update] [--e2e-users] [--skip-build] [--dry-run]` | Render, build and install the scoped app with `now-sdk` (CI mode, OAuth), then write the connection properties. `--e2e-users` also creates the e2e users and opens the e2e write-back ceiling |
| `setup-cert.sh [--rotate\|--link\|--print\|--print-key]` | external-oauth: create the signing keystore, JWT Keys and JWT Provider on the instance; write the public key to `.env`. `--link` re-points `x_<scope>.jwt_provider` at the existing provider; `--print` shows the integration SQL; `--print-key` prints the bare key |
| `run-atf.sh [--suite NAME]` | Run the app's ATF suite through the CI/CD API and wait for the result |
| `set-svc-network-policy.sh [--apply] [--nat-cidr <cidr>] [--allow-observed] [--replace] [--user NAME]` | Let Cloudflare egress (and the pool NAT) reach Snowflake as the PAT user (`scripts/lib/svc-policy.sh`). Dry run by default |
| `smoke-test.sh [EDGE_URL]` | Read-only post-deploy check: `/healthz`, `/session/info`, `/embed/` framed only by the instance, 401/403s, hardening, service READY, instance `agents/config` |
| `pdi-keepalive.sh` | Headless `/login.do` sign-in so a Personal Developer Instance is not reclaimed (run weekly) |
| `teardown.sh <mode> [plan\|down] [--run ID] [--yes] [--keep-worker] [--keep-instance] [--drop-ingress-policy] [--verify]` | Remove an e2e stack, including the scoped app, signing key and e2e users on the instance. `plan` by default. `--drop-ingress-policy` (alone, or with a mode) also detaches and drops `AGENTS_SN_INGRESS_POLICY` |

## e2e (`apps/servicenow/e2e/`)

| Entry point | What it runs |
|---|---|
| `npm run e2e:servicenow:pr` | Harness and local-edge suites; no credentials, no instance (CI) |
| `run-cycle.sh <mode> --run ID --yes [--teardown]` | Deploy, use (live specs and ATF) and tear down a throwaway run stack for one mode |
