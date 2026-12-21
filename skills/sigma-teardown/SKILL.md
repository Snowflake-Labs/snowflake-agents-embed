---
name: sigma-teardown
version: "1.0"
description: >
  Removes the Snowflake and Cloudflare objects created for the Sigma plugin host: an e2e run
  stack via teardown.sh, or a long-lived install by hand. Use when the user asks to tear down,
  clean up or uninstall Sigma. The user removes the Sigma plugin and workbook themselves.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Tear down Sigma

Runbook: [docs/sigma/sigma-install.md](../../docs/sigma/sigma-install.md#9-tear-down). Teardown is destructive and touches shared Snowflake, Cloudflare and Sigma, so ask first and name what will be removed.

## Hard rules

- Read only `apps/sigma/.env`. Never print secret values.
- Confirm the account first: `snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME()"`. Stop on a mismatch.
- Always run `plan` and show the exists/missing list before `down`. Never run `down` without the user's explicit yes.
- Never touch Cortex agents, other hosts' objects (Teams, Tableau, Power BI), the `snowflake-cowork` plugin or `apps/sigma/.env`.
- Never edit the account network policy or `ACCOUNT_VPN_POLICY_SE`. Drop only `AGENTS_SIGMA_*` policies, through `teardown.sh` (it detaches them from `AGENTS_SIGMA_*` users first and stops on any other holder).
- The user removes the Sigma plugin element, the custom plugin and the workbook by hand. The scripts and you never modify Sigma.
- Scripts are not executable: run them with `bash`.

## Case 1: e2e run stack

A stack made by `e2e-stack.sh <mode> up --run <ID>`.

```
bash apps/sigma/scripts/teardown.sh <mode> plan --run <ID>
bash apps/sigma/scripts/teardown.sh <mode> down --run <ID> --yes --purge-overlays
bash apps/sigma/scripts/teardown.sh <mode> plan --run <ID> --verify
```

`--verify` exits 1 if anything is left. The run's `.env.e2e.<mode>-<ID>` overlay is kept for the live e2e projects unless `--purge-overlays`. Other flags: `--keep-worker`, `-c <conn>`, `--shared`, which also drops the shared e2e test principals, `AGENTS_SIGMA_E2E_BLOCK_POLICY` and the `AGENTS_SIGMA_E2E_AUTH` authentication policy, and `--drop-ingress-policy` (not with `--run`), which detaches and drops `AGENTS_SIGMA_INGRESS_POLICY` (a greenfield step: the live edge stops reaching SPCS). `external-oauth` without `--run` drops the shared `AGENTS_SIGMA_EXTOAUTH` integration, so confirm no other run uses it. The script refuses a name without the E2E marker, a protected long-lived name and an account mismatch. It never touches `IMAGE_REPO`, the compute pool, `AGENTS_SIGMA_SVC` or any PAT, nor the ingress policy without `--drop-ingress-policy`.

## Case 2: long-lived install

Ask which pieces to remove, then run in order:

1. Node edge: stop and remove the container (it keeps no state).
2. Worker (optional): from `packages/sigma-edge`, `npx wrangler delete --name agents-embed-sigma`.
3. As SYSADMIN: `DROP SERVICE IF EXISTS AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA`.
4. As ACCOUNTADMIN, only for a full retire:
   1. Drop `AGENTS_SIGMA_OAUTH` and any external-oauth integration first (an integration that names a policy blocks the policy drop). The shared external-oauth integration `AGENTS_SIGMA_EXTOAUTH` is dropped only after confirming no other install or run uses it.
   2. Policies: `bash apps/sigma/scripts/teardown.sh <mode> plan --shared --drop-ingress-policy`, confirm, then `down --yes --shared --drop-ingress-policy --keep-worker`. It unsets `AGENTS_SIGMA_INGRESS_POLICY` and the e2e policies from the `AGENTS_SIGMA_*` users (`AGENTS_SIGMA_SVC` too) and drops them, plus `AGENTS_SIGMA_E2E_AUTH` and that mode's long-lived e2e stack.
   3. Remove the service PAT: `ALTER USER AGENTS_SIGMA_SVC REMOVE PROGRAMMATIC ACCESS TOKEN AGENTS_SIGMA_INGRESS_PAT` (an older install may use another name: `SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER AGENTS_SIGMA_SVC`).
   4. Back up the end-user role before dropping it: `bash scripts/role-grants.sh save --host sigma --exclude-db AGENTS_SIGMA_APP_DB` (writes `apps/sigma/.teardown/AGENTS_SIGMA_USER.sql`, gitignored). After a re-install, `bash scripts/role-grants.sh replay --host sigma` restores the grants.
   5. Drop `AGENTS_SIGMA_APP_POOL`, `AGENTS_SIGMA_EAI` and `AGENTS_SIGMA_APP_DB`, then the role `AGENTS_SIGMA_USER` and user `AGENTS_SIGMA_SVC`.
5. Sigma, done by the user: remove the `snowflake-agents-dev` plugin element from workbooks, then the custom plugin under Administration, Custom plugins.

## Keep

Cortex agents, other hosts' objects, `apps/sigma/.env`, the `snowflake-cowork` plugin, and the saved `apps/sigma/e2e/.auth/sigma.json` unless the user wants it deleted.

## Verify

Re-run the plan with `--verify` (Case 1), or `SHOW SERVICES LIKE 'AGENTS_SIGMA' IN SCHEMA AGENTS_SIGMA_APP_DB.PUBLIC` and `SHOW SECURITY INTEGRATIONS LIKE 'AGENTS_SIGMA%'` (Case 2) and report what remains.
