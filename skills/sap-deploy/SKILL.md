---
name: sap-deploy
version: "1.0"
description: >
  Installs, updates and troubleshoots Snowflake Agents for SAP (ABAP package and ICF service on S/4HANA, UI5 shell plugin,
  SPCS service and Cloudflare Worker edge serving the /embed/ SPA). Use when the user asks to install, deploy, update,
  switch auth or network mode, register the plugin in the Fiori launchpad, or debug the SAP host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for SAP

Canonical runbook: [docs/sap/sap-install.md](../../docs/sap/sap-install.md). Follow it; do not invent a second one.
Errors: [docs/sap/sap-troubleshooting.md](../../docs/sap/sap-troubleshooting.md). Versions and spike results:
[docs/sap/sap-versions.md](../../docs/sap/sap-versions.md).

## Hard rules

- Read only `apps/sap/.env` (and `.env.test` for `--e2e-users`). Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `SAP_SHARED_SECRET`,
  `EDGE_SESSION_SECRET`, `SAP_OAUTH_PRIVATE_KEY`, `SAP_DEPLOY_PASSWORD`, an `SFA_E2E_*` password, a CSRF token or a JWT. Report keys as set
  or empty.
- The SAP system may be shared. Create only `ZSFAGENTS*` objects, the ICF node `/sap/bc/zsfagents`, BSP `ZSFAGENTS_UI`, roles
  `ZSFAGENTS_USER`/`ZSFAGENTS_ADMIN` and `SFA_E2E_*` users. Ask before touching anything else (other users, system parameters,
  shared transports, SLT or ODP objects).
- Registering the plugin (catalog, `Shell-plugin` target mapping, role) is an admin step in a customizing transport: give the user
  the exact steps from install §4 and never reuse someone else's transport. To test before registration, the console snippet in install §4
  loads the plugin for one session. Role menu and profile (PFCG) stay manual: the role-to-catalog tables are not safe to write by hand.
- Before any live write, say what it changes and its blast radius (SAP system and client, Snowflake account, Cloudflare account) and
  wait for approval: `deploy-abap.sh`, `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `deploy-spcs.sh`,
  `fill-secrets.sh`, `create-oauth-integration.sh --apply`, `set-edge-secrets.sh`, `deploy-edge.sh`, SQL, role grants. Read-only checks (`validate-env.sh`, `--live`, `smoke-test.sh`, `--dry-run`) still need a go-ahead the first time.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--update`, `--replace`,
  `--update-env`).
- Write-back stays default-deny unless the user names the kinds, fields and objects to allow (`SAP_WRITEBACK_KINDS`, then
  `ZSFAGENTS_CFG`, then the plugin's `allowedKinds`).
- The service PAT must have `ROLE_RESTRICTION = 'AGENTS_SAP_USER'` and a restricted network policy.
- Try a password once and stop on a 401 (lockout). Never use the deploy user's initial password for launchpad form logon.
- Never commit `.env` values, the SAP host or a rendered config. Containers run as `node`.

## Intent

| User asks | Go to |
|---|---|
| First install | Preflight, then install §3 |
| Register the plugin in the launchpad | install §4 (manual admin step) |
| Object page section | install §5 |
| Update the ABAP code or the plugin | `deploy-abap.sh` (add `--skip-ui5` for ABAP only) |
| Rotate the signing key | install §9, then `setup-pse.sh --write` and `set-edge-secrets.sh` |
| Change auth mode | install §6 |
| Write-back, ceilings | install §7 |
| Self-hosted edge | [sap-deploy-edge-node](../sap-deploy-edge-node/SKILL.md) |
| Uninstall | [sap-teardown](../sap-teardown/SKILL.md) |
| An error | the troubleshooting table |

## Preflight

1. `bash apps/sap/scripts/validate-env.sh` (offline); `--live` also probes the edge (`/api/config` same-origin), the ICF `/config`
   route and, in `external-oauth`, `/issuer`. Fix every `FAIL`. A sessionless `/api/config` 401 with a JSON `"error"` body is the
   container answering (expected in `external-oauth`), not PAT drift; `"responseType":"ERROR_UNAUTHORIZED"` is the ingress refusing
   the PAT. `SAP system timed out at SAP_BASE_URL`: this machine's egress IP is not on the CAL system's allowlist, or the system
  is stopped (troubleshooting, *SAP CAL system stopped*).
2. Confirm the Snowflake account: `snow sql -c <SNOWFLAKE_CONNECTION> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME()"`.
3. Confirm the SAP system: `SAP_BASE_URL`, `SAP_SID`, `SAP_CLIENT`; ask whether it is a sandbox or a system with a change process.

## Install outline (details in install §3)

SAP may live in a different Snowflake account from the other hosts: set `SNOWFLAKE_CONNECTION` in `apps/sap/.env` to that
account's `snow` connection before step 1. Every script uses it (`-c` overrides it); never run a bare `snow` command for SAP
without `-c <SNOWFLAKE_CONNECTION>`. Set `SAP_EDGE_URL` and `ALLOWED_ORIGIN` (the SAP origin) up front.

1. Bootstrap: `snow sql -c <SNOWFLAKE_CONNECTION> -f apps/sap/scripts/bootstrap-snowflake.sql` as ACCOUNTADMIN (idempotent).
2. PAT: `mint-svc-pat.sh` (plan, then `--apply`): `AGENTS_SAP_INGRESS_PAT` on `AGENTS_SAP_SVC`, restricted to `AGENTS_SAP_USER`,
   written to `SPCS_PAT`.
3. Policy: `set-svc-network-policy.sh` (dry run, then `--apply`). After the first 390422, re-run with `--nat-cidr`
   ([docs/spcs-nat.md](../../docs/spcs-nat.md)).
4. `set-edge-secrets.sh --generate-only` (edge secrets, `SAP_SHARED_SECRET` and the issuer key into `.env`; nothing pushed).
5. Fill secrets: `fill-secrets.sh` (dry run, then `--apply`).
6. OAuth integration (`external-oauth`): `create-oauth-integration.sh` (prints the SQL), then `--apply`.
7. `deploy-spcs.sh --create`: grants the endpoint to `AGENTS_SAP_USER` and writes `SPCS_BASE`, replacing an older value from a
   dropped service. Its smoke test is skipped until the edge exists.
8. `deploy-abap.sh --create` (tables, classes, BSP, ICF node, signing PSE, roles, configuration); then `setup-pse.sh --write`.
9. Edge: `set-edge-secrets.sh --create`, then `deploy-edge.sh --create`.
10. Re-run `deploy-abap.sh` (no `--create`). Existing config rows are kept, so if `SAP_EDGE_URL` changed, change the
    `EDGE_ORIGIN` row in `ZSFAGENTS_CFG` itself (`validate-env.sh --live` warns while they differ).
11. The user registers the plugin and assigns `ZSFAGENTS_USER` (install §4).
12. `validate-env.sh --live` (also the Snowflake side through `SNOWFLAKE_CONNECTION`), `smoke-test.sh` (READY through the same
    connection; the ICF `/config` check is skipped without `SAP_BASE_URL`), then a question on a sales order.

Offline checks: `bash apps/sap/scripts/tests/dry-run.sh`, `npm run check:seams`, `npm run e2e:sap:pr`. The live Playwright project
(`--project=live`) needs the `SFA_E2E_*` users and touches the SAP system: ask first.
