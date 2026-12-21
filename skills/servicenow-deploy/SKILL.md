---
name: servicenow-deploy
version: "1.0"
description: >
  Installs, updates and troubleshoots Snowflake Agents for ServiceNow (SPCS service, Cloudflare
  Worker edge serving the /embed/ SPA, and the Fluent scoped app with its bridge page, portal widget,
  Scripted REST API and JWT provider) on any instance, including a Personal Developer Instance.
  Use when the user asks to install, deploy, update, switch auth or network mode, place the chat in
  a workspace or portal, or debug the ServiceNow host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for ServiceNow

Canonical runbook: [docs/servicenow/servicenow-install.md](../../docs/servicenow/servicenow-install.md). Follow it; do not
invent a second one. Errors: [docs/servicenow/servicenow-troubleshooting.md](../../docs/servicenow/servicenow-troubleshooting.md)
(N1 to N39), indexed in [references/failures.md](references/failures.md).

## Hard rules

- Read only `apps/servicenow/.env`. Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `SERVICENOW_SHARED_SECRET`, `EDGE_SESSION_SECRET`,
  `SERVICENOW_OAUTH_CLIENT_SECRET`, `SNOWFLAKE_PRIVATE_KEY`, an instance password, an OAuth access token or a JWT. Report keys as
  set or empty.
- Use the OAuth client (client credentials) for every instance call. Do not retry basic auth after a 401: new PDIs block it and
  repeated failures can lock the admin account (N1).
- The user does every browser step themselves: the PDI sign-up and password change, the OAuth client, UI Builder placement,
  Page Designer. Give exact steps; never drive their browser session.
- Before any live write, say what it changes and its blast radius (Snowflake account, Cloudflare account, which instance), and
  wait for approval: SQL, `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `fill-secrets.sh --apply`, `deploy-spcs.sh`, `set-edge-secrets.sh`,
  `deploy-edge.sh`, `setup-cert.sh` (also `--link`), `deploy-sn.sh` (without `--dry-run`), `run-atf.sh`, role grants. Read-only checks
  (`validate-env.sh`, `--live`, `smoke-test.sh`, `--dry-run`) still need a go-ahead the first time, because they call the account
  and the instance.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--restart`, `--update`,
  `--replace`, `--update-env`).
- Write-back properties (`allow_writeback`, `writeback_kinds`, `updatable_fields`, `create_tables`) stay default-deny unless the
  user names the kinds, fields and tables to allow.
- Never touch a real person's network policy. Only `AGENTS_SN_SVC` (`set-svc-network-policy.sh`) is scripted.
- The service PAT must have `ROLE_RESTRICTION = 'AGENTS_SN_USER'` and a restricted network policy.
- The rendered scope and app are never committed: `deploy-sn.sh` renders into a temp copy. Commit `src/fluent/generated/keys.ts`
  after a Fluent change. Never commit `.env` values, the VPC service id or a `wrangler.deploy.tmp.json`.
- Service owner is SYSADMIN; secrets and integrations are ACCOUNTADMIN. Containers run as `node`.

## Intent

| User asks | Go to |
|---|---|
| A test instance | install §1.1 (PDI, password change, OAuth client, keep-alive) |
| First install | Preflight, then install §4 steps 1 to 11 |
| Place the chat (workspace, portal) | install §4 step 10 |
| Update code, the scoped app, an edge secret, a property | install §5 table |
| Change auth mode | install §5 *Switching the auth mode* |
| `hybrid` / `privatelink` | [servicenow-private-connectivity.md](../../docs/servicenow/servicenow-private-connectivity.md) |
| Write-back, admin ceiling | install §9 |
| Rotate the signing key, PAT, OAuth client or secrets | install §11 |
| Now Assist or Virtual Agent | install §13 (not implemented) |
| Self-hosted edge | [servicenow-deploy-edge-node](../servicenow-deploy-edge-node/SKILL.md) |
| Uninstall, e2e cleanup | [servicenow-teardown](../servicenow-teardown/SKILL.md) |
| An error | [references/failures.md](references/failures.md), then the N entry |

## Preflight

1. `bash apps/servicenow/scripts/validate-env.sh`. It checks `.env` offline, including `SERVICENOW_SCOPE` (N6) and the mode's
   keys; `--live` adds the OAuth token (N2) and the instance properties. Fix every `FAIL` before going on.
2. Confirm the account: `snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME()"`. Ask the user if it
   matches the account they mean. On a re-install, `validate-env.sh --live -c <conn>` also checks the role's agent and endpoint
   grants, that it reads no secret, and `AGENTS_SN_SVC`'s network policy.
3. Confirm the instance: `SERVICENOW_INSTANCE_URL`, and that it is awake (N34). Ask whether it is a PDI, sub-production or
   production instance; production installs go through the customer's change process.
4. `now-sdk --version` (4.6 or later).

## Install outline (details in install §4)

1. `bootstrap-snowflake.sql` as ACCOUNTADMIN (idempotent).
2. `mint-svc-pat.sh` (plan, then `--apply`): the role-restricted PAT for `AGENTS_SN_SVC`, written to `SPCS_PAT`.
3. `set-svc-network-policy.sh` (dry run, then `--apply`). Re-run after the first 390422 to add the SPCS NAT /24 (N14,
   [spcs-nat.md](../../docs/spcs-nat.md)).
4. Set `SERVICENOW_EDGE_URL` to the planned Worker origin, then `fill-secrets.sh` (dry run, then `--apply`).
5. `deploy-spcs.sh --create`; it writes the ingress URL to `SPCS_BASE` and skips the smoke test until the edge exists.
6. `set-edge-secrets.sh --create`, `deploy-edge.sh --create`; check `SERVICENOW_EDGE_URL` and put the instance origin in
   `ALLOWED_ORIGIN`.
7. `deploy-sn.sh --create --dry-run`, then `deploy-sn.sh --create`.
8. `external-oauth` (after the app is installed): `setup-cert.sh` (`--link` if the provider already exists); integration
   `AGENTS_SN_EXTOAUTH` with `--print-key` and the blocked roles list; push edge secrets and redeploy the edge.
   `snowflake-oauth`: the Snowflake OAuth integration and `OAUTH_*` keys.
9. `x_<scope>.user` for users; their claim value equals a Snowflake `LOGIN_NAME` (`external-oauth`).
10. User places the chat (UI Builder iFrame or the portal widget).
11. `validate-env.sh --live`, `CONN=<conn> smoke-test.sh` (READY is checked only with `CONN` or `SERVICE` set), `run-atf.sh`,
    then a question on a record (install §10). A sessionless `/api/config` 401 with a JSON `"error"` body is the container
    answering in `external-oauth`/`snowflake-oauth`, not PAT drift; `"responseType":"ERROR_UNAUTHORIZED"` is.

Offline checks: `bash apps/servicenow/scripts/tests/dry-run.sh`, `npx now-sdk build --frozenKeys` in `apps/servicenow/sn-app`,
`npm run check:seams`.

## Troubleshooting

Match the exact message in [references/failures.md](references/failures.md). For a symptom without a message, use the
troubleshooting doc's [diagnostics](../../docs/servicenow/servicenow-troubleshooting.md#3-diagnostics-not-errors): the sign-in
message, the bridge page console, the action log, System Logs, `wrangler tail`, service logs and `LOGIN_HISTORY`. Private path:
SNPL1 to SNPL4 and the shared PL1 to PL14.
