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

- `validate-env.sh [--live]` read-only check; `deploy-spcs.sh` runs it first.
- `sync-env.sh` fills `apps/slack/.env` from the repo-root `.env`.
- `bootstrap-dev-spcs.sql`, `create-dev-service.sql` create the database, pool, EAI and service.
- `fill-dev-secrets.sh [-o file]` writes the service's Snowflake secrets (temp file, removed on exit).
- `mint-svc-pat.sh [--apply] [--replace]` mints the role-restricted `SPCS_PAT`.
- `set-svc-network-policy.sh [--apply]` restricts the service user's network policy.
- `create-oauth-integration.sh [--apply]` creates `AGENTS_SLACK_OAUTH` for the edge host.
- `create-app.sh [--dry-run|--update|--icon]` creates the Slack app from `slack-manifest.template.json`;
  `--icon` uploads `icon.png` (rendered from `icon.svg`, the Teams logo without rounded corners).
- `push-dev-image.sh`, `deploy-spcs.sh [--no-build]` build, push and roll the service.
- `set-edge-secrets.sh [--create]`, `deploy-edge.sh [--create] [--no-build]` set up the Worker.
  `wrangler.jsonc` keeps placeholder KV and VPC ids; `deploy-edge.sh` renders a temp config from
  `SLACK_KV_NAMESPACE_ID` and `SPCS_VPC_SERVICE_ID`.
- `smoke-test.sh` read-only post-deploy check.
- `teardown.sh [plan|down --yes]` removes the install; the Slack app and network policy stay.
- `tests/dry-run.sh` offline test of all of the above against stubs.
