---
name: salesforce-deploy
version: "1.1"
description: >
  Installs, updates and troubleshoots Snowflake Agents for Salesforce (SPCS service, Cloudflare
  Worker edge, LWC and Visualforce metadata, static resource) in any org: production, Developer
  Edition, sandbox, Trailblaze or scratch. Use when the user asks to install, deploy, update,
  switch auth or network mode, migrate from CoWork, or debug the Salesforce host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for Salesforce

Canonical runbook: [docs/salesforce/salesforce-install.md](../../docs/salesforce/salesforce-install.md). Follow it; do not
invent a second one. Errors: [docs/salesforce/salesforce-troubleshooting.md](../../docs/salesforce/salesforce-troubleshooting.md)
(S1 to S33), indexed in [references/failures.md](references/failures.md).

## Hard rules

- Read only `apps/salesforce/.env`. Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `SALESFORCE_SHARED_SECRET`, `EDGE_SESSION_SECRET`,
  `SNOWFLAKE_PRIVATE_KEY` or an sf access token. Report keys as set or empty.
- The user runs `sf org login web` (and `sf org create scratch`) themselves, prefixed with `!`: it opens a browser. Never log in
  for them or read the sf auth files.
- Before any live write, say what it changes and its blast radius (Snowflake account, Cloudflare account, which org), and wait
  for approval: SQL, `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `fill-secrets.sh --apply`, `deploy-spcs.sh`, `set-edge-secrets.sh`,
  `deploy-edge.sh`, `deploy-sfdc.sh` (without `--dry-run`), `sf org assign permset`. Read-only checks (`validate-env.sh`,
  `--live`, `smoke-test.sh`, `--dry-run`) still need a go-ahead the first time, because they call the account.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--restart`, `--replace`,
  `--update-env`).
- Never touch a real person's network policy. Only `AGENTS_SFDC_SVC` (`set-svc-network-policy.sh`) is scripted. For a user's
  policy or anything account-level, show the SQL and its rollback, and let an admin run it.
- The service PAT must have `ROLE_RESTRICTION = 'AGENTS_SFDC_USER'` and a restricted network policy.
- Rendered metadata is never committed: `deploy-sfdc.sh` renders into a temp copy. Never commit `.env` values, the VPC service id,
  or a `wrangler.deploy.tmp.json`.
- Service owner is SYSADMIN; secrets and integrations are ACCOUNTADMIN. Containers run as `node`.

## Intent

| User asks | Go to |
|---|---|
| First install | Preflight, then install §4 steps 1 to 11 |
| Update code, an edge secret, the edge URL | install §5 table |
| Change auth mode | install §5 *Switching the auth mode* |
| `hybrid` / `privatelink` | [salesforce-private-connectivity.md](../../docs/salesforce/salesforce-private-connectivity.md) |
| Write-back, admin ceiling | install §9 |
| Rotate the certificate, PAT or secrets | install §11 |
| Move from CoWork | install §13 |
| Self-hosted edge | [salesforce-deploy-edge-node](../salesforce-deploy-edge-node/SKILL.md) |
| Uninstall, e2e cleanup | [salesforce-teardown](../salesforce-teardown/SKILL.md) |
| An error | [references/failures.md](references/failures.md), then the S entry |

## Preflight

1. `bash apps/salesforce/scripts/validate-env.sh`. It checks `.env` offline, including `SF_ORG_ALIAS` (S2) and the mode's keys;
   `--live` adds the sf CLI and login check (S1, S3). Fix every `FAIL` before going on.
2. Confirm the account: `snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME()"` with the
   connection in `SNOWFLAKE_CONNECTION`. Ask the user if it matches the account they mean.
3. Confirm the org: `sf org display -o "$SF_ORG_ALIAS"` (instance URL, username; never the access token). If it is not logged
   in, ask the user to run `! sf org login web --instance-url <SF_LOGIN_URL> -a <alias>` (S3).
4. Ask the org type. Production needs `RunLocalTests` (never `--no-tests`); a sandbox uses `test.salesforce.com`; a scratch org is
   created from a Dev Hub with `apps/salesforce/config/project-scratch-def.json`.

## Install outline (details in install §4)

Every script's `snow` call uses `-c <conn>`, else `SNOWFLAKE_CONNECTION` from `.env`. Set it before step 1.

1. `bootstrap-snowflake.sql` as ACCOUNTADMIN (idempotent).
2. `mint-svc-pat.sh` (plan, then `--apply`): role-restricted PAT `AGENTS_SFDC_EDGE` on `AGENTS_SFDC_SVC`, written to `SPCS_PAT`.
3. `set-svc-network-policy.sh` (dry run, then `--apply`). Re-run after the first 390422 to add the SPCS NAT /24 with `--nat-cidr`
   (S14, [docs/spcs-nat.md](../../docs/spcs-nat.md)).
4. `fill-secrets.sh` (dry run, then `--apply`).
5. `deploy-spcs.sh --create`. It grants the endpoint to `AGENTS_SFDC_USER` and writes the ingress URL to `SPCS_BASE` (it stops
   if `SPCS_BASE` holds another URL: `--no-build --update-env` replaces it). Its smoke test is skipped until the edge exists.
6. `set-edge-secrets.sh --create`, `deploy-edge.sh --create`; put the Worker origin in `SALESFORCE_EDGE_URL`.
7. User logs in to the org (`!`).
8. `external-oauth`: user creates `SnowflakeAgentsCert` in Setup; `setup-cert.sh`; integration `AGENTS_SFDC_EXTOAUTH`; push edge
   secrets and redeploy the edge.
9. `deploy-sfdc.sh --dry-run`, then `deploy-sfdc.sh`.
10. Permission set, Federation IDs (`external-oauth`), Lightning page.
11. `validate-env.sh --live` (also the Snowflake side: account, `AGENTS_SFDC_USER` grants, `AGENTS_SFDC_SVC` policy), then
    `smoke-test.sh` (service `READY` through `SNOWFLAKE_CONNECTION`, `CONN` or `SERVICE`; it waits up to `SMOKE_WAIT_S`, default
    120, for the edge), then a question in the component (install §10).

Offline checks: `bash apps/salesforce/scripts/tests/dry-run.sh`, `npm run check:seams`.

## Troubleshooting

Match the exact message in [references/failures.md](references/failures.md). For a symptom without a message, use the
troubleshooting doc's [diagnostics](../../docs/salesforce/salesforce-troubleshooting.md#3-diagnostics-not-errors): the
sign-in status table, service logs, `wrangler tail`, Apex debug logs and `LOGIN_HISTORY`. Private path: SFPL1 to SFPL4 and the
shared PL1 to PL14.
