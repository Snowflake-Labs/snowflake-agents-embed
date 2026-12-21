---
name: slack-deploy
version: "1.0"
description: >
  Deploys and troubleshoots Snowflake Agents for Slack (Unofficial) (standalone SPCS
  Path A, Cloudflare Worker or self-hosted Node edge, Slack app from a manifest,
  account linking with Sign in with Slack and Snowflake OAuth, write-back). Use when the
  user asks to install, deploy, update or debug the Slack app, its events URL, /snowflake,
  account linking, write-back, SPCS ingress or the web SPA.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for Slack

Canonical runbook: [docs/slack/slack-install.md](../../docs/slack/slack-install.md). Follow it; do not invent a second one.
Errors: [docs/slack/slack-troubleshooting.md](../../docs/slack/slack-troubleshooting.md) (I1 to I10, R1 to R17), indexed by
exact message in [references/failures.md](references/failures.md). Architecture:
[docs/slack/slack-architecture.md](../../docs/slack/slack-architecture.md).

Slack has Path A only: a standalone SPCS service, an edge (Cloudflare Worker by default) and a Slack app created from
`apps/slack/slack-manifest.template.json`. There is no Native App.

## Hard rules

- Scripts read only `apps/slack/.env`. Read it only to check which keys exist; report keys as set or empty. **Never print**
  `SPCS_PAT`, `SNOWFLAKE_PAT`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_CLIENT_SECRET`, `SLACK_CONFIG_TOKEN`,
  `SLACK_CONFIG_REFRESH_TOKEN`, `SLACK_SHARED_SECRET`, `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET`, OAuth client secrets or wrangler secret values.
- **Live deploy and e2e touch shared Snowflake, Cloudflare and the Slack workspace, so ask first.** Before each live step,
  say what it changes and wait for approval: `bootstrap-dev-spcs.sql`, `create-app.sh` (without `--dry-run`),
  `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `create-oauth-integration.sh --apply`,
  `fill-dev-secrets.sh` (applies by default), `push-dev-image.sh`, `deploy-spcs.sh` (with or without `--create`),
  `set-edge-secrets.sh`, `deploy-edge.sh` (`--create` may create the KV namespace), `scripts/role-grants.sh replay`, any app
  install or reinstall, and the live Playwright projects (`features`, `bot`). `create-app.sh` rotates the configuration token
  pair when `SLACK_CONFIG_REFRESH_TOKEN` is set, so run it from one `.env` only. Read-only checks (`validate-env.sh --live`, `smoke-test.sh`) still need a
  go-ahead the first time, because they call the live edge and account.
- **Never commit rendered values or secrets.** `deploy-edge.sh` renders a temp wrangler config and removes it on exit; never
  commit `.env` values, a rendered `create-dev-service.sql` (`deploy-spcs.sh --create` renders it into a temp file),
  `SLACK_KV_NAMESPACE_ID`, `SPCS_VPC_SERVICE_ID` or
  `apps/slack/e2e/.auth/`.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--replace`, `--update`,
  `--update-env`).
- Before any state-changing Snowflake SQL, run `SELECT CURRENT_ACCOUNT_NAME()` and confirm it is the account that hosts
  `AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK`. `SPCS_PAT` must come from that account.
- Network policy, security integration, user and grant changes are account-level: show the SQL (the scripts' plan output)
  and wait for approval. Only `AGENTS_SLACK_SVC` (`set-svc-network-policy.sh`, never `SNOWFLAKE_USER` from `.env`) is
  scripted; the script refuses a user outside `AGENTS_SLACK_*`. Never edit the account network policy or a person's policy.
- The edge PAT is `AGENTS_SLACK_INGRESS_PAT` on `AGENTS_SLACK_SVC`, always with `ROLE_RESTRICTION = 'AGENTS_SLACK_USER'`
  (`mint-svc-pat.sh` does this).
- Use a dev workspace first. Installing the app makes its events reach the edge at once.
- Service owner is **SYSADMIN**; secrets and integrations are ACCOUNTADMIN. Containers run as `node`.
- `snow -c <conn>` goes **after** the subcommand. Scripts under `apps/slack/scripts/` are not executable; invoke them with
  `bash`.

## Intent

| User asks | Go to |
|---|---|
| First install | Preflight, then Steps 1 to 12 (install §3) |
| Roll the server | `bash apps/slack/scripts/deploy-spcs.sh -c <conn>` (`--no-build` to reuse the image; `--migrate-state` if it stops on `EXPIRES_AT`; `--update-env` to replace a stale `SPCS_BASE`). `--create` is for the first install only |
| Roll the SPA or Worker, change an edge secret | `set-edge-secrets.sh` if a secret changed, then `deploy-edge.sh` |
| Manifest or scope change | `create-app.sh --update`; reinstall if scopes changed |
| Write-back ceiling | `SLACK_ALLOW_WRITEBACK`, `SLACK_WRITEBACK_KINDS`, `SLACK_WRITEBACK_CHANNELS`; `deploy-spcs.sh --sync-writeback`; `create-app.sh --update` if `createCanvas` was added |
| Channel default agents | install §9.1 |
| Local dev | install Appendix B (Socket Mode, service modes only) |
| Self-hosted edge | [slack-deploy-edge-node](../slack-deploy-edge-node/SKILL.md) |
| Uninstall, e2e cleanup | [slack-teardown](../slack-teardown/SKILL.md) |
| An error | [references/failures.md](references/failures.md), then the I or R entry |

## Preflight

From the repo root (read-only):

```bash
test -f apps/slack/.env || cp apps/slack/.env.example apps/slack/.env
npm ci
command -v snow && command -v docker && command -v jq
snow sql -c <conn> -q "SELECT CURRENT_USER(), CURRENT_ACCOUNT_NAME(), CURRENT_ROLE()"
(cd packages/slack-edge && npx wrangler whoami)
bash apps/slack/scripts/validate-env.sh            # --live -c <conn> adds edge /healthz and Snowflake grants and policy (no PAT check)
```

`bash apps/slack/scripts/sync-env.sh --check` lists keys still unset (names only) when the repo-root `.env` is the source.

Key keys (presence only): `SNOWFLAKE_ACCOUNT`, `DEFAULT_AGENT_FQN`, `SLACK_AUTH_MODE` (default `snowflake-oauth`),
`NETWORK_MODE` (default `public`), `EDGE_PUBLIC_URL` (bare https origin, not `pages.dev`), `SLACK_QUERY_WAREHOUSE`,
`SLACK_CONFIG_TOKEN` and `SLACK_CONFIG_REFRESH_TOKEN`, then after app creation `SLACK_APP_ID`, `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN`, `SLACK_CLIENT_ID`,
`SLACK_CLIENT_SECRET`, `SLACK_BOT_USER_ID`, `SLACK_TEAM_ID` (required), and `SLACK_KV_NAMESPACE_ID` (`deploy-edge.sh
--create` fills it). Per mode: `SNOWFLAKE_OAUTH_CLIENT_ID`/`_SECRET` and `SNOWFLAKE_OAUTH_SCOPE` (unset means
`session:role:AGENTS_SLACK_USER`) (`snowflake-oauth`), `EXTERNAL_OAUTH_*` (`external-oauth`), `SNOWFLAKE_PAT` (`pat`),
`SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE` and `SLACK_ALLOW_KEYPAIR=1` (`keypair-service`).

## Steps

Full detail: [slack-install.md § 3](../../docs/slack/slack-install.md#3-install-path-a). In order, asking before each live
step:

1. `snow sql -c <conn> -f apps/slack/scripts/bootstrap-dev-spcs.sql` (ACCOUNTADMIN; idempotent). After a teardown, also
   `bash scripts/role-grants.sh replay --host slack -c <conn>` (the saved agent and data grants of `AGENTS_SLACK_USER`).
2. `bash apps/slack/scripts/create-app.sh --dry-run`, then `create-app.sh`. Set `SLACK_APP_ID`, then `create-app.sh --icon`
   (or upload `apps/slack/icon.png` under Basic Information if Slack refuses the token).
3. The user installs the app in the workspace and copies the signing secret, client id/secret, bot token and `auth.test`
   `user_id`/`team_id` into `.env`. Do not ask them to paste the values into chat.
4. `bash apps/slack/scripts/mint-svc-pat.sh -c <conn>` (plan), then `--apply` (`--replace` to rotate, and on a re-install:
   the old `SPCS_PAT` belonged to the dropped user).
5. `bash apps/slack/scripts/set-svc-network-policy.sh -c <conn> --nat-cidr <pool NAT /24>` (plan), then `--apply`. The NAT
   range: [spcs-nat.md](../../docs/spcs-nat.md); without it, re-run in step 12.
6. `snowflake-oauth` only: `bash apps/slack/scripts/create-oauth-integration.sh -c <conn>` (plan), then `--apply`. The user
   reads the client id and secret into `.env`.
7. `bash apps/slack/scripts/fill-dev-secrets.sh -c <conn>` (`--output FILE` writes the SQL for review instead).
8. `bash apps/slack/scripts/deploy-spcs.sh -c <conn> --create`: builds, pushes, renders `create-dev-service.sql` from `.env`
   into a temp file and creates the service as SYSADMIN with the endpoint grant; saves `SPCS_BASE` and skips its smoke test
   until the edge exists. It refuses an existing service.
9. `bash apps/slack/scripts/set-edge-secrets.sh --create` (generates `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET` and
   `SLACK_SHARED_SECRET` if absent; pushes `SNOWFLAKE_OAUTH_SCOPE` or its default).
10. `bash apps/slack/scripts/deploy-edge.sh --create`: finds or creates the KV namespace `SLACK_BOT_LINKS` and saves
    `SLACK_KV_NAMESPACE_ID` (a set id is kept), then deploys.
11. `bash apps/slack/scripts/create-app.sh --update`; the events URL must show **Verified**. Reinstall if scopes changed.
12. Re-run step 5 with `--nat-cidr` after the first turn if the NAT /24 was not known (`390422` in the log), then
    `CONN=<conn> smoke-test.sh` and `validate-env.sh --live -c <conn>`.

`local-pat` is dev only and refused in production. `keypair-service` needs `SLACK_ALLOW_KEYPAIR=1`. Socket Mode
(`SLACK_TRANSPORT=socket`) is local dev with a service mode only. `hybrid` and `privatelink` need `SPCS_VPC_SERVICE_ID`;
`deploy-edge.sh --public|--privatelink` overrides `NETWORK_MODE`.

## Verify

```bash
CONN=<conn> bash apps/slack/scripts/smoke-test.sh          # a https://<edge> argument wins over EDGE_PUBLIC_URL
```

| Check | Expected |
|---|---|
| `smoke-test.sh` | edge `/healthz` ok, unsigned webhook 401, `/api` 403 without an Origin and 401 without a session, `/api/token` 404, service `READY` (only with `CONN` or `SERVICE`) |
| Events URL | **Verified** in Event Subscriptions |
| DM, @mention, assistant pane, App Home | An answer streams; chart and table render |
| `/snowflake help` | Ephemeral help within 3 s |
| Per-user modes | Sign-in button links the account once; `EDGE_PUBLIC_URL` opens the SPA signed in |
| `/snowflake writeback` | `Write-back is on in …` or `Write-back is off in …`, matching the ceiling |

Offline checks: `bash apps/slack/scripts/tests/dry-run.sh`, `npm test -w packages/slack-server -w packages/slack-edge`,
`npx playwright test -c apps/slack/e2e/playwright.config.ts --project edge-local` (no creds). Live projects (`features`,
`bot`) touch the workspace and Snowflake: ask first.

Container log:

```bash
snow sql -c <conn> -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK',0,'agents-slack-app',400)"
```

Worker log: `(cd packages/slack-edge && npx wrangler tail agents-embed-slack)`.

## Known failure modes

Match the exact message in [references/failures.md](references/failures.md). The most common:

| Result | Next |
| --- | --- |
| Events URL not verified, 401 at the edge | Signing secret on the Worker; edge deployed? (I1, I2) |
| Events from the workspace never answered, nothing logged | `SLACK_TEAM_ID` pin drops other teams with an empty 200 (I4) |
| `SLACK_KV_NAMESPACE_ID is unset; re-run with --create …`, `… is not a KV namespace on this Cloudflare account` | `deploy-edge.sh --create` (I3) |
| `tooling.tokens.rotate failed`, `token_expired` from `create-app.sh` | New configuration token pair (I9) |
| Service not `READY`, `SLACK_STATE_TABLE is required when NODE_ENV=production …` | Boot refusal; service logs (I5) |
| Sign-in button loops, `link_required`; `reauth_required` after 12 h | R2 |
| "different user or workspace" | `SLACK_TEAM_ID` or wrong browser session (I4, R3) |
| 503 `Retry-After: 5`, "Snowflake did not renew your sign-in just now…" | Transient token refresh failure (R4) |
| `390422` / network policy message | Service-user policy (I8) |
| `SNOWFLAKE_OAUTH_SCOPE must include session:role:<ROLE>` | I10 |
| `Not applied (createCanvas): The Slack app is missing the scope …` | `canvases:write`: ceiling, `create-app.sh --update`, reinstall |
| No chart, no stream, no assistant pane, slash timeout | R5 to R9 |

## Self-hosted edge

Use [slack-deploy-edge-node](../slack-deploy-edge-node/SKILL.md).

## Tear down

Only if the user asks. Use the [slack-teardown](../slack-teardown/SKILL.md) skill.
