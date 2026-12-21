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
- The network policies (`AGENTS_JIRA_INGRESS_POLICY`, `AGENTS_JIRA_PORTAL_POLICY`) stay unless `--drop-ingress-policy`. With it,
  the script unsets them only from `AGENTS_JIRA_*` users whose own policy they are. Never unset a policy by hand: an e2e user's own
  policy (such as `AGENTS_JIRA_E2E_POLICY` on `AGENTS_JIRA_E2E_USER`) must stay.
- The script saves the grants of `AGENTS_JIRA_USER` and `AGENTS_JIRA_PORTAL` to `apps/jira/.teardown/` before it drops them, and
  refuses the drop when the backup fails. Never delete those files before the replay.
- Never print secrets. The Forge CLI login comes from `JIRA_USERNAME` / `JIRA_API_TOKEN`.
- The Forge app registration (developer console) is not deleted by the script; the user deletes it there if they want.

## Steps

1. `bash apps/jira/scripts/teardown.sh plan [--drop-ingress-policy]` (read-only; still ask before the first run, it calls Jira,
   Cloudflare and Snowflake). An `unknown` Forge installation means `forge install list` failed: fix the Forge login
   ([J2](../../docs/jira/jira-troubleshooting.md#j2)) before `down`.
2. Confirm the list with the user, naming each site and account.
3. `bash apps/jira/scripts/teardown.sh down --yes [--keep-*] [--drop-ingress-policy]`. A greenfield run:
   `down --yes --keep-projects --drop-ingress-policy`.
4. It ends with a verify pass; `teardown.sh plan --verify` exits 1 while anything remains or is unknown. Report what is left and why.
5. After the re-install ([jira-deploy](../jira-deploy/SKILL.md), install §4 step 2): `bash scripts/role-grants.sh replay --host jira`
   and `bash scripts/role-grants.sh replay --host jira --role AGENTS_JIRA_PORTAL`; report any grant that names a missing object.
