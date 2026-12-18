# Snowflake Agents for Jira (Unofficial)

A Forge app that embeds Cortex agent chat in Jira Cloud: an issue panel, the issue context, a global and a project page, a
dashboard gadget over a JQL query, and a comment bot that answers when it is @mentioned or a comment starts with `/snowflake`.
When an admin allows it, the agent can add comments, update fields, create, link and transition issues, open an issue or run a
JQL search from the answer.

See [docs/jira/jira-install.md](../../docs/jira/jira-install.md) for install, auth modes, the edge session, network policies and the
admin ceiling, and [docs/jira/jira-troubleshooting.md](../../docs/jira/jira-troubleshooting.md) for errors. There is no Native App for
Jira: install is SPCS + edge + Forge only (Path A).

The SPA is `packages/jira` (a Forge Custom UI resource); the SPCS backend is `packages/jira-server`; the Cloudflare Worker / Node edge
is `packages/jira-edge`. The edge serves no pages. Forge calls it with a Forge Invocation Token (FIT) on `/session/forge` and
`/api/jira/events`; in `external-oauth` mode it is also the External OAuth issuer Snowflake trusts (`JIRA_EDGE_OAUTH`) and publishes
its keys at `/.well-known/jwks.json`. The Forge app shell (manifest template and icon) is `forge/`.

## Layout

| Path | Purpose |
|---|---|
| `Dockerfile`, `service_spec.yml` | SPCS server image and service spec |
| `edge.Dockerfile` | Self-hosted Node edge image |
| `forge/` | Forge manifest template and icon; `deploy-forge.sh` renders `manifest.yml` and `static/chat/` here (gitignored) |
| `scripts/` | Install, deploy, secrets, network policy, smoke test and teardown |
| `scripts/tests/dry-run.sh` | Offline check of the scripts against stubbed `snow`/`curl`/`npx`/`docker`/`forge`/`node` |

## Scripts (`apps/jira/scripts/`)

All read only `apps/jira/.env` (copy `.env.example`; its commented sections at the end cover local dev and the self-hosted Node
edge). `teardown.sh` also reads the e2e site keys from `apps/jira/.env.test`. They fail loudly, never print a secret and never modify
an existing resource without an explicit flag.

| Script | What it does |
|---|---|
| `sync-env.sh [--check] [--force] [--from P]` | Copy the repo-root `.env` `JIRA_*` keys into `apps/jira/.env` and `.env.test` (`JIRA_SITE_URL` from `JIRA_INSTANCE`); never prints values |
| `validate-env.sh [--live]` | Read-only `.env` check; `--live` also probes the edge and asks the Atlassian org admin API that `JIRA_SITE_URL` is a Jira workspace of `JIRA_ORGANISATION_ID` |
| `bootstrap-snowflake.sql` | Path A bootstrap as ACCOUNTADMIN: database, image repo, pool, network rules, EAI, secrets, state table, roles `AGENTS_JIRA_USER` and `AGENTS_JIRA_PORTAL`, service users. Idempotent |
| `set-svc-network-policy.sh [--apply] [--nat-cidr <cidr>] [--allow-observed] [--replace] [--user NAME]` | Let Cloudflare egress (and the pool NAT) reach Snowflake as `AGENTS_JIRA_SVC`. Dry run by default |
| `mint-svc-pat.sh [--apply] [--replace] [--days N]` | Mint the edge's `SPCS_PAT` on `AGENTS_JIRA_SVC` with `ROLE_RESTRICTION = AGENTS_JIRA_USER`. Plan only by default |
| `set-edge-secrets.sh [--create] [--public\|--hybrid\|--privatelink]` | Push the Worker secrets; generates `EDGE_SESSION_SECRET`, `JIRA_SHARED_SECRET` and (external-oauth) the RSA issuer key when absent |
| `set-edge-secrets.sh --generate-only \| --print-public-key \| --rotate-key \| --drop-previous-key` | Generate the secrets without a Worker, print the issuer public key, or rotate it in two steps (Snowflake first, then the edge) |
| `create-oauth-integration.sh [--update] [--apply]` | Render `create-oauth-integration.sql` and create (or `--update`) `JIRA_EDGE_OAUTH`. Dry run by default |
| `fill-secrets.sh [--apply] [--restart]` | Write the container's SECRET values from `.env` (mktemp, deleted after). Dry run by default |
| `deploy-spcs.sh [--create] [--no-build] [--skip-validate] [-c <conn>]` | Build, push and roll the service onto the new image digest; `--create` creates it with `QUERY_WAREHOUSE` and the endpoint grant |
| `deploy-edge.sh [--create] [--public\|--hybrid\|--privatelink]` | Deploy the Worker per `NETWORK_MODE` (privatelink renders a temp config with `SPCS_VPC_SERVICE_ID`) |
| `deploy-forge.sh [--env E] [--no-build] [--no-lint] [--deploy] [--install [--site H] [--upgrade]]` | Build the SPA for the edge, render the Forge app and `forge lint`; deploys and installs only with the flags, and installs only on a `JIRA_ALLOWED_SITES` host. Needs Node 22.23.4 or newer |
| `smoke-test.sh` | Read-only post-deploy check: `/healthz`, 401/403 gating, JWKS, CORS preflight, `/api/config`, hardening, service READY |
| `teardown.sh [plan\|down] [--yes] [--keep-projects\|--keep-forge\|--keep-worker\|--keep-snowflake]` | Remove the install and the e2e projects (`SFAGT*` on the sandbox site, `SFJSM*` on the JSM site). `plan` by default; `down --yes` ends with a verify pass |

First install, in order (JIRA_EDGE_URL is known up front: `https://agents-embed-jira.<account>.workers.dev` or your own domain):

1. `sync-env.sh`, then run `bootstrap-snowflake.sql` as ACCOUNTADMIN.
2. `set-edge-secrets.sh --generate-only` (secrets and issuer key into `.env`), then `create-oauth-integration.sh --apply` (external-oauth).
3. `fill-secrets.sh --apply`, then `deploy-spcs.sh --create --skip-validate`; set `SPCS_BASE` from `SHOW ENDPOINTS IN SERVICE`.
4. `set-svc-network-policy.sh --apply`, `mint-svc-pat.sh --apply`, `deploy-edge.sh --create`, `set-edge-secrets.sh`.
5. `deploy-forge.sh --deploy --install`; set `JIRA_ALLOWED_INSTALLATIONS` (`forge install list`) and `ALLOWED_ORIGIN` (the Custom UI
   origin), then re-run `set-edge-secrets.sh` and `fill-secrets.sh --apply --restart`.
6. `smoke-test.sh` and `validate-env.sh --live`.

## e2e

The e2e keys live in `apps/jira/.env.test` (copy `.env.test.example`). The Jira Software specs run on a sandbox site
(`JIRA_E2E_SITE`, host must contain `sandbox`) in `SFAGT*` projects. The JSM specs run in `SFJSM*` projects, on `JIRA_E2E_JSM_SITE`
when the sandbox has no JSM (a JSM sandbox needs JSM Premium). `teardown.sh` moves those projects, and only those, to the Jira trash:
`SFAGT*` only on the sandbox, `SFJSM*` only on the JSM site. It refuses any other key and refuses `SAM1` and `SMS` by name.

| Entry point | What it runs |
|---|---|
| `bash apps/jira/scripts/tests/dry-run.sh` | Every script against stubs; no network, no credentials |
| `bash apps/jira/scripts/teardown.sh plan` | Lists the e2e projects, the Forge installation, the Worker and the Snowflake objects that exist |

Live runs touch shared Snowflake, Cloudflare and the Jira sandbox; ask before running them.
