---
name: jira-deploy
version: "1.0"
description: >
  Installs, updates and troubleshoots Snowflake Agents for Jira (SPCS service, Cloudflare Worker edge, External OAuth
  integration, Forge app) on a Jira Cloud site, including the comment bot and the JSM customer portal. Use when the user asks
  to install, deploy, update, switch auth or network mode, rotate the issuer key, or debug the Jira host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for Jira

Canonical runbook: [docs/jira/jira-install.md](../../docs/jira/jira-install.md). Follow it; do not invent a second one. Design:
[jira-architecture.md](../../docs/jira/jira-architecture.md). Errors: [jira-troubleshooting.md](../../docs/jira/jira-troubleshooting.md)
(J1 to J23), indexed in [references/failures.md](references/failures.md).

## Hard rules

- Read only `apps/jira/.env` (and `.env.test` for e2e). Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `JIRA_SHARED_SECRET`,
  `EDGE_SESSION_SECRET`, `JIRA_OAUTH_PRIVATE_KEY`, `JIRA_API_TOKEN`, `JIRA_PASSWORD`, `JIRA_API_KEY` or a private key file. Report
  keys as set or empty.
- The user runs `forge register` themselves (`! forge register`): it accepts the Atlassian Developer Terms on their behalf. Never
  accept terms for them.
- Before any live write, say what it changes and its blast radius (Snowflake account, Cloudflare account, which Jira site), and
  wait for approval: SQL, `grant-agent.sh --apply`, `create-oauth-integration.sh --apply`, `set-svc-network-policy.sh --apply`,
  `mint-svc-pat.sh --apply`, `fill-secrets.sh --apply`, `deploy-spcs.sh`, `set-edge-secrets.sh`, `deploy-edge.sh`,
  `deploy-forge.sh --deploy/--install`, `scripts/role-grants.sh replay`.
  Read-only checks (`validate-env.sh --live`, `CONN=<conn> smoke-test.sh`, `teardown.sh plan`) still need a go-ahead the first time.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--update`, `--replace`).
- The Forge app installs only on hosts in `JIRA_ALLOWED_SITES`. Never install on a site the user did not name.
- `JIRA_API_KEY` is an org admin key: read-only checks only, never deployed, never sent to the edge or the container.
- Never touch a real person's network policy. Only `AGENTS_JIRA_SVC` (`set-svc-network-policy.sh`) and
  `AGENTS_JIRA_PORTAL_SVC` (`set-svc-network-policy.sh --portal`, NAT only) are scripted; the script refuses other users.
- The service PAT must have `ROLE_RESTRICTION = 'AGENTS_JIRA_USER'` and a restricted network policy.
- Never commit `apps/jira/forge/manifest.yml`, `forge/static/`, `.env` values, the VPC service id or a real site name.
- The Forge CLI needs Node 22.23.4+; on an older default Node, prefix Forge commands with `PATH=/opt/homebrew/opt/node@26/bin:$PATH`.

## Intent

| User asks | Go to |
|---|---|
| First install | Preflight, then install §4 steps 1 to 12 |
| Update code, a secret, the edge URL | install §5 |
| Change auth mode | install §5 *Switching the auth mode*, §7 |
| Rotate the issuer key, PAT or secrets | install §11 |
| Write-back, admin ceiling, project settings | install §9 |
| Comment bot, JSM portal | install §13 |
| `hybrid` / `privatelink` | [jira-private-connectivity.md](../../docs/jira/jira-private-connectivity.md) |
| Self-hosted edge | [jira-deploy-edge-node](../jira-deploy-edge-node/SKILL.md) |
| Uninstall, e2e cleanup | [jira-teardown](../jira-teardown/SKILL.md) |
| Live tests | [jira-e2e](../jira-e2e/SKILL.md) |
| An error | [references/failures.md](references/failures.md), then the J entry |

## Preflight

1. `bash apps/jira/scripts/sync-env.sh --check` (names only), then `bash apps/jira/scripts/validate-env.sh`. Fix every `FAIL`.
2. Confirm the Snowflake account: `snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME()"`. Put the
   connection in `SNOWFLAKE_CONNECTION` (the scripts use it when no `-c` is given).
3. Confirm the Jira site and that it is the one the user means; with `JIRA_API_KEY` set, `validate-env.sh --live` checks it belongs
   to `JIRA_ORGANISATION_ID` and lists its apps (needs JSM for the portal).
4. `node --version` for Forge (J1).

## Install outline (details in install §4)

1. `.env`, `sync-env.sh`, `validate-env.sh`.
2. `bootstrap-snowflake.sql` as ACCOUNTADMIN, then `grant-agent.sh` and `--apply` (a re-install after a teardown:
   `bash scripts/role-grants.sh replay --host jira` instead, plus `--role AGENTS_JIRA_PORTAL` with the portal).
3. User runs `! forge register`; set `JIRA_FORGE_APP_ARI` (full ARI).
4. `set-edge-secrets.sh --generate-only`.
5. `external-oauth`: `create-oauth-integration.sh`, then `--apply`.
6. `fill-secrets.sh --apply`, `deploy-spcs.sh --create` (saves `SPCS_BASE`; skips its smoke test before the edge exists).
7. `set-svc-network-policy.sh --nat-cidr <pool NAT /24> --apply` ([spcs-nat.md](../../docs/spcs-nat.md)), `mint-svc-pat.sh --apply`
   (`--replace` on a re-install: the old `SPCS_PAT` is stale).
8. `deploy-edge.sh --create`, `set-edge-secrets.sh`.
9. `JIRA_ALLOWED_SITES`, then `deploy-forge.sh --deploy --install --update-env` (`--prune-installations` on a re-install; adds the installation id to
   `JIRA_ALLOWED_INSTALLATIONS`).
10. `ALLOWED_ORIGIN`: `node apps/jira/e2e/find-customui-origin.mjs --site <host>` (saved session; prints origins only); then
    `set-edge-secrets.sh`, `fill-secrets.sh --apply --restart`.
11. Project settings page per project (agent, write-back kinds). Portal: install §13 (`grant-agent.sh --portal --register-key --apply`,
    `set-svc-network-policy.sh --portal --nat-cidr <cidr> --apply`).
12. `smoke-test.sh` (READY through `CONN` or `SNOWFLAKE_CONNECTION`), `validate-env.sh --live` (Snowflake grants and policies
    too; a sessionless `/api/config` 401 with a JSON `"error"` body is expected in `external-oauth`, not PAT drift), a question
    in the issue panel, a `/snowflake` comment.

Offline checks: `bash apps/jira/scripts/tests/dry-run.sh`, `npm run check:seams`, `npm test -w packages/jira-edge`.
