---
name: jira-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Jira: the e2e projects (SFAGT* on the sandbox, SFJSM* on the JSM site), the Forge
  installation, the edge Worker and the Snowflake objects, by wrapping apps/jira/scripts/teardown.sh (plan, confirm, down,
  verify). Use when the user asks to uninstall, tear down, clean up e2e projects or greenfield the Jira host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Tear down Snowflake Agents for Jira

Reference: [jira-install.md §12](../../docs/jira/jira-install.md#12-tear-down) and `apps/jira/scripts/teardown.sh` (its header lists
every object in drop order).

## Rules

- Always run `bash apps/jira/scripts/teardown.sh plan` first and show the user the full list. `down` needs their explicit yes for
  that list, then `down --yes`.
- The script deletes Jira projects only with the `SFAGT` prefix on `JIRA_E2E_SITE` (host must contain `sandbox`) and the `SFJSM`
  prefix on `JIRA_E2E_JSM_SITE`, moved to the Jira trash (restorable for 60 days). It refuses every other key and refuses `SAM1` and
  `SMS` by name. Never work around these rules, never delete a project by hand, and never empty the Jira trash.
- Scope with `--keep-projects`, `--keep-forge`, `--keep-worker`, `--keep-snowflake`. For e2e cleanup only:
  `down --yes --keep-forge --keep-worker --keep-snowflake`.
- Never print secrets. The Forge CLI login comes from `JIRA_USERNAME` / `JIRA_API_TOKEN`.
- The Forge app registration (developer console) is not deleted by the script; the user deletes it there if they want.

## Steps

1. `bash apps/jira/scripts/teardown.sh plan` (read-only; still ask before the first run, it calls Jira, Cloudflare and Snowflake).
2. Confirm the list with the user, naming each site and account.
3. `bash apps/jira/scripts/teardown.sh down --yes [--keep-*]`.
4. It ends with a verify pass; `teardown.sh plan --verify` exits 1 while anything remains. Report what is left and why.
