# Snowflake Agents for Sigma Computing (Unofficial)

Sigma workbook plugin that embeds Cortex agent chat. It reads one workbook element's data and, when an admin allows it, sets or
clears workbook controls from the answer.

See [docs/sigma/sigma-install.md](../../docs/sigma/sigma-install.md) for install, auth modes, the edge session, network policies and the
admin ceiling, and [docs/sigma/sigma-troubleshooting.md](../../docs/sigma/sigma-troubleshooting.md) for errors. A sample workbook on the
Superstore 360 data is described in [examples/superstore-360/sigma](../../examples/superstore-360/sigma/README.md). There is no Native App
for Sigma: install is SPCS + edge only.

Local development:

```bash
npm run dev:sigma
```

The plugin SPA is `packages/sigma`; the SPCS backend is `packages/sigma-server`; the Cloudflare Worker / Node edge is
`packages/sigma-edge`. There is no package file: you register the edge URL as a custom plugin in Sigma Administration.

## Layout

| Path | Purpose |
|---|---|
| `Dockerfile`, `service_spec.yml` | SPCS server image and service spec |
| `edge.Dockerfile` | Self-hosted Node edge image |
| `scripts/` | Install, deploy, secrets, network policy, smoke test, e2e stacks and teardown |
| `scripts/tests/dry-run.sh` | Offline check of the scripts against stubbed `snow`/`curl`/`wrangler` (runs in CI) |
| `e2e/` | Playwright suites, runners, the saved-session helper and the docs capture spec |

## Scripts (`apps/sigma/scripts/`)

All read only `apps/sigma/.env` (copy `.env.example`; its commented sections at the end cover local dev and the self-hosted Node edge). They fail loudly and never
modify an existing resource without an explicit flag. None of them modify Sigma.

| Script | What it does |
|---|---|
| `bootstrap-dev-spcs.sql` | Path A bootstrap: database, image repo, pool, network rules, EAI, secrets, role, service user. Idempotent |
| `create-dev-service.sql` | Create `AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA` as SYSADMIN |
| `push-dev-image.sh [--no-build] [-c <conn>]` | First linux/amd64 `:latest` push to `IMAGE_REPO` |
| `fill-dev-secrets.sh [--keep] [-c <conn>]` | Apply the `ALTER SECRET` SQL from `.env` (mktemp, deleted after); never echoes values |
| `validate-env.sh [--live]` | Read-only `.env` check; `--live` also probes the edge and service |
| `deploy-spcs.sh [--no-build] [--skip-validate] [-c <conn>]` | Build, push and roll the service onto the new image digest |
| `set-edge-secrets.sh [--create] [--name <worker>]` | Push the Worker secrets; generates `EDGE_SESSION_SECRET` if absent |
| `deploy-edge.sh [--public\|--privatelink] [--create] [--no-build]` | Build the SPA and deploy the Worker per `NETWORK_MODE` |
| `set-svc-network-policy.sh [--apply] [--nat-cidr <cidr>] [--allow-observed] [--replace] [--user NAME]` | Let Cloudflare egress (and the pool NAT) reach Snowflake as the PAT user. Dry run by default |
| `rotate-secret.sh --shared [--no-edge] [-c <conn>]` | Rotate `SIGMA_SHARED_SECRET` in `.env`, the SPCS secret and the Worker |
| `smoke-test.sh` | Read-only post-deploy check: `/healthz`, SPA, 401/403s, CORS, edge-session probes, service READY |
| `sync-env.sh [--check] [--force] [--from P]` | Map the repo-root `.env` into `apps/sigma/.env` and `.env.test`; never prints values |
| `e2e-stack.sh <mode> [plan\|up\|down\|status] [--yes] [--run ID] [--grant-tools]` | Per-mode e2e stacks. `plan` by default; changes only with `--yes` |
| `teardown.sh <mode> [plan\|down] [--run ID] [--yes] [--keep-worker] [--shared] [--verify]` | Remove an e2e stack. `plan` by default |

## e2e (`apps/sigma/e2e/`)

| Entry point | What it runs |
|---|---|
| `npm run e2e:sigma:pr` / `run-e2e.sh pr` | Harness and local-edge suites; no credentials, no Sigma login (CI) |
| `run-e2e.sh local` | Feature suite against a local `sigma-server` in `local-pat` (`E2E_SIGMA_LOCAL=1`) |
| `npm run e2e:sigma` / `run-e2e.sh live [mode]` | Live suites on the Sigma test workbook under one auth mode |
| `npm run e2e:sigma:matrix` / `run-e2e.sh matrix [modes...]` | Every auth mode, then features, chat, history and the Node edge |
| `run-cycle.sh <mode> [--run ID] [--keep] [--dry-run]` | Deploy, use and tear down a throwaway SPCS run stack for one mode |
| `save-session.sh` | You sign in to Sigma once in a headed browser; saves the gitignored `.auth/sigma.json` |
| `npx playwright test -c apps/sigma/e2e/playwright.capture.config.ts` | Docs screenshots for `docs/sigma/images/` ([Appendix B](../../docs/sigma/sigma-install.md#appendix-b-e2e-and-docs-capture)) |

Live runs touch shared Snowflake, Cloudflare and Sigma; ask before running them. The live specs skip when the saved session is missing or
expired. The [`sigma-e2e`](../../skills/sigma-e2e/SKILL.md) skill walks through them.
