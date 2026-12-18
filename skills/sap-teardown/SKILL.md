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
  `ZSFAGENTS_UI`, the ICF node, the two roles, `SFA_E2E_*` users). `ZSFAGENTS_LOG` is the write-back audit trail: offer to export
  it first. Nothing else on the system is touched.
- Never drop what other hosts share: the agent and its tools, users' roles, a real person's network policy.
- The catalog, the `Shell-plugin` target mapping and the role assignment from install §4 are the admin's to remove; say so.
- The ICF node delete uses an API that has not been run live; if it fails, give the user the SICF steps.

## Steps

1. `bash apps/sap/scripts/teardown.sh plan` (read-only; lists each object as exists or missing).
2. After approval: `down --yes` for Snowflake and the edge; add `--abap` only when the user asks for the SAP objects too.
3. `teardown.sh plan --verify` exits 1 if anything remains.
4. Local: clear secrets from `apps/sap/.env` and any `.env.node-edge`; rotate anything that was ever exposed.
