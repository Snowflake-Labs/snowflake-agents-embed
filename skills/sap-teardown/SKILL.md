---
name: sap-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for SAP: the Worker or Node edge, the SPCS service and Snowflake objects, and (only with --abap)
  the ZSFAGENTS objects, ICF node, BSP and SFA_E2E_* users on the SAP system, via apps/sap/scripts/teardown.sh. Use when the user
  asks to tear down, wipe or uninstall the SAP host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Tear down Snowflake Agents for SAP

Runbook: [install §10](../../docs/sap/sap-install.md#10-tear-down). Everything here is destructive.

## Rules

- Read only `apps/sap/.env`; never print secrets, passwords or JWTs.
- Confirm the targets first: `SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME();` and `SAP_BASE_URL` with `SAP_CLIENT`. Ask the
  user to confirm both are the ones to wipe.
- Show the plan per stage and get explicit approval for each. `teardown.sh` plans first, `down` needs `--yes`, `--verify` checks after.
- The SAP system may be shared. `--abap` removes only names in `apps/sap/scripts/names.sh` (ZSFAGENTS classes and tables, BSP
  `ZSFAGENTS_UI`, the ICF nodes, `SFA_E2E_*` users). `ZSFAGENTS_LOG` is the write-back audit trail: offer to export
  it first. Nothing else on the system is touched.
- The PFCG roles `ZSFAGENTS_USER` and `ZSFAGENTS_ADMIN` are never deleted by the script (no writes to the `agr_*` tables). `down
  --abap` prints the step and fails until they are gone: the user deletes each in PFCG (*Role > Delete*) and records it in a
  transport request they own, then re-runs `down`. Never delete them another way.
- The Snowflake side goes through `SNOWFLAKE_CONNECTION` (or `-c`); SAP may be in a different account from the other hosts, so
  check the account it names.
- Never drop what other hosts share: the agent and its tools, users' roles, a real person's network policy.
- The catalog, the `Shell-plugin` target mapping and the role assignment from install §4 are the admin's to remove; say so.
- The ICF node delete uses an API that has not been run live; if it fails, give the user the SICF steps.

## Steps

1. `bash apps/sap/scripts/teardown.sh plan` (read-only; lists each object as exists or missing). Add `--drop-ingress-policy`
   when the ingress policy goes too (off by default).
2. After approval: `down --yes` for Snowflake and the edge; add `--abap` only when the user asks for the SAP objects too.
   - Policies are detached first: with `--drop-ingress-policy` the script unsets `AGENTS_SAP_INGRESS_POLICY` from `AGENTS_SAP_*`
     users only, then drops it; another user carrying it stops the drop ([docs/spcs-nat.md](../../docs/spcs-nat.md#tear-down)).
     Report that user; never unset it yourself.
   - Before it drops `AGENTS_SAP_USER`, the script saves the role's grants to `apps/sap/.teardown/AGENTS_SAP_USER.sql` (the same as
     `bash scripts/role-grants.sh save --host sap --exclude-db AGENTS_SAP_APP_DB`) and keeps the role if that fails.
3. `teardown.sh plan --verify` exits 1 if anything remains.
4. After a re-install: `bash scripts/role-grants.sh replay --host sap`.
5. Local: clear secrets from `apps/sap/.env` and any `.env.node-edge`; rotate anything that was ever exposed. Keep
   `apps/sap/.teardown/` until the replay is done.
