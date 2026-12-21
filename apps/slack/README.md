# Snowflake Agents for Slack (Unofficial)

Slack app that brings Cortex agent chat into channels, DMs and threads. Architecture:
[docs/slack/slack-architecture.md](../../docs/slack/slack-architecture.md).

The SPA is `packages/slack`; the SPCS backend is `packages/slack-server`; the Cloudflare
Worker / Node edge is `packages/slack-edge`.

Local development (Socket Mode, no edge; uncomment the Local development section of `.env.example` in `.env`):

```bash
npm run dev:slack-server
```

## Scripts (`apps/slack/scripts/`)

All read only `apps/slack/.env` (copy `.env.example`; its commented sections at
the end cover local dev and the self-hosted Node edge). Anything that
changes a live resource is a plan until you pass `--apply`, `--yes`, `--create`,
`--update` or `--replace`.

- `validate-env.sh [--live] [-c <conn>]` read-only check; `--live` adds the edge `/healthz` and Snowflake checks
  (account, `AGENTS_SLACK_USER` agent and endpoint grants, no secret grants, the `AGENTS_SLACK_SVC` policy).
  `deploy-spcs.sh` runs it first.
- `sync-env.sh [--check|--force]` fills `apps/slack/.env` from the repo-root `.env`.
- `bootstrap-dev-spcs.sql` creates the database, pool, EAI, secrets, state table, role and service user.
- `fill-dev-secrets.sh [-c <conn>] [-o file]` writes the service's Snowflake secrets (temp file, removed on exit).
- `mint-svc-pat.sh [--apply] [--replace]` mints the role-restricted `SPCS_PAT` on `AGENTS_SLACK_SVC` (scripts/lib/pat.sh);
  `--replace` also on a re-install.
- `set-svc-network-policy.sh [--nat-cidr CIDR] [--apply]` sets `AGENTS_SLACK_INGRESS_POLICY` on `AGENTS_SLACK_SVC`
  (scripts/lib/svc-policy.sh; see docs/spcs-nat.md for the NAT range).
- `create-oauth-integration.sh [--apply]` creates `AGENTS_SLACK_OAUTH` for the edge host.
- `create-app.sh [--dry-run|--update|--icon]` creates the Slack app from `slack-manifest.template.json`;
  `--icon` uploads `icon.png` (rendered from `icon.svg`, the Teams logo without rounded corners). With
  `SLACK_CONFIG_REFRESH_TOKEN` set it first rotates the configuration token pair (`tooling.tokens.rotate`) and saves both.
- `deploy-spcs.sh [--create] [--no-build] [--update-env] [--sync-writeback] [--migrate-state]` builds, pushes and rolls the
  service; `--create` renders `create-dev-service.sql` from `.env` into a temp file and creates it. Saves an empty
  `SPCS_BASE`; skips the smoke test until the edge exists. `push-dev-image.sh` only pushes.
- `set-edge-secrets.sh [--create]`, `deploy-edge.sh [--create] [--no-build]` set up the Worker.
  `wrangler.jsonc` keeps placeholder KV and VPC ids; `deploy-edge.sh` renders a temp config from
  `SLACK_KV_NAMESPACE_ID` and `SPCS_VPC_SERVICE_ID`. `deploy-edge.sh --create` finds or creates the KV namespace
  `SLACK_BOT_LINKS` when the id is unset. `set-edge-secrets.sh` pushes `SNOWFLAKE_OAUTH_SCOPE`
  (default `session:role:AGENTS_SLACK_USER`).
- `smoke-test.sh` read-only post-deploy check.
- `teardown.sh [plan|down --yes] [--keep-worker] [--drop-ingress-policy]` removes the install; saves the role's grants
  to `apps/slack/.teardown/` first (replay: `bash scripts/role-grants.sh replay --host slack`). The Slack app stays,
  and the network policy unless `--drop-ingress-policy`.
- `tests/dry-run.sh` offline test of all of the above against stubs.
