---
name: powerbi-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Power BI (Unofficial): the Fabric reports and org visual, the
  Cloudflare Worker or self-hosted Node edge, the SPCS service and the Snowflake objects
  bootstrap-dev-spcs.sql created. Fabric steps are manual; the edge and Snowflake objects go through
  apps/powerbi/scripts/teardown.sh (plan, confirm, down, verify).
  Use when the user asks to tear down, wipe, uninstall or greenfield the Power BI visual or its stack.
user-invocable: true
allowed-tools:
  - read
  - bash
---

## What it does

Power BI has no e2e run stacks (names never carry `E2E_<RUN>`). There is one long-lived install per account. The Fabric
items are removed by hand (step 1); `apps/powerbi/scripts/teardown.sh` removes the Worker and the Snowflake objects. Canonical steps: [powerbi-install.md § 10](../../docs/powerbi/powerbi-install.md#10-tear-down).

**This destroys shared resources** in Snowflake, Fabric and Cloudflare. Confirm each group with the user before running
anything that changes state. Do **not** run this skill while only authoring or reviewing it. Never print `SPCS_PAT`,
`SNOWFLAKE_PAT`, `POWERBI_SHARED_SECRET`, `OBO_CLIENT_SECRET`, `EDGE_SESSION_SECRET`, any `PBI_*` value or a bearer token.

Ask the user which scope they want before step 0:

- **Partial** (the usual case): suspend or drop only what they name, e.g. the service and pool, keeping the edge,
  visual and reports.
- **Full wipe**: everything in the runbook.

## Keep (unless the user says otherwise)

- The docs stack is intentionally kept for screenshot re-captures: the Fabric report **Superstore 360** and its semantic
  model, the org visual **Snowflake Agent** (gateway build) and the gateway edge `agents-embed-powerbi`. Remove them only
  on an explicit request that names them.
- Teams and Tableau objects (`AGENTS_TEAMS_*`, `AGENTS_TABLEAU_*`, `COWORK_*`), their Workers and Entra apps.
- Cortex agents (`DEFAULT_AGENT_FQN`) and the `SUPERSTORE` database.
- The Entra apps behind `OBO_CLIENT_ID` and `GATEWAY_CLIENT_ID`, and the service principal behind `PBI_CLIENT_ID`. Never
  `az ad app delete`.
- Fabric tenant settings (custom visuals, AAD auth for visuals) and the workspace itself.
- `apps/powerbi/.env`, `.env.test` and `apps/powerbi/e2e/.state/`.
- Never edit `ACCOUNT_VPN_POLICY_SE` or the account network policy.

## Prerequisites

- `snow` default connection able to run `SYSADMIN` and `ACCOUNTADMIN` SQL. `snow -c <conn>` goes after the subcommand.
- Wrangler logged in; run it from `packages/powerbi-edge`.
- For Fabric item deletes: a Fabric admin in the browser, or the service principal (`PBI_TENANT_ID`, `PBI_CLIENT_ID`,
  `PBI_CLIENT_SECRET`, `PBI_WORKSPACE_ID` in the repo-root `.env`) with workspace Admin or Member.
- zsh: single-quote SQL that contains `!` (`!ALL_ENDPOINTS_USAGE`).

## Manual runbook

### 0. Preflight (read-only)

```bash
bash apps/powerbi/scripts/teardown.sh [--drop-ingress-policy] [-c <conn>]   # plan: exists/missing per object
```

Plan and `down` both stop unless the snow connection is `SNOWFLAKE_ACCOUNT` from `apps/powerbi/.env` (`down` also refuses when
that key is unset). Also run, read-only:

```sql
SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ROLE();       -- must be SNOWFLAKE_ACCOUNT from apps/powerbi/.env
SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER AGENTS_POWERBI_SVC;   -- names only; never the secret
SHOW SECURITY INTEGRATIONS LIKE '%POWERBI%';
```

Also, from `packages/powerbi-edge`: `npx wrangler deployments list --name agents-embed-powerbi`. For the Node edge, `docker ps`
on its host. For Fabric, list the workspace's reports (Superstore 360, Snowflake Agents E2E) and Admin portal >
*Organizational visuals*. Show the user the results and get confirmation for the scope.

### 1. Fabric (only items the user named)

Do these first: once the edge or service is gone, reports that use the visual only show errors.

- **Org visual:** Admin portal > *Organizational visuals* > the visual (`Snowflake Agent`, id `<guid>_OrgStore`) > *Delete*.
  The user performs this in the browser. Reports that use it then show *This visual is no longer available*.
- **Reports and semantic models:** in the workspace, delete *Snowflake Agents E2E* (and its model *Snowflake Agents E2E Model*)
  and, only on an explicit request, *Superstore 360* and its model. With the service principal, use the Fabric items API
  (`DELETE https://api.fabric.microsoft.com/v1/workspaces/<ws>/items/<id>`; list with `GET .../items?type=Report` and
  `?type=SemanticModel`). Get the token in a variable; never echo it. `publish-report.mjs` and `global-setup.ts` recreate them.

### 2. Partial: stop spend only

`ALTER SERVICE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI SUSPEND;` and `ALTER COMPUTE POOL AGENTS_POWERBI_POOL SUSPEND;` (resume
with `RESUME`), and stop here. A Node edge: `docker stop` and `docker rm` its container, then remove its volume only on
confirmation (see [powerbi-deploy-edge-node](../powerbi-deploy-edge-node/SKILL.md)). The script never touches a Node edge.

### 3. Full: `teardown.sh down` (confirm first)

```bash
bash apps/powerbi/scripts/teardown.sh down --yes [--keep-worker] [--drop-ingress-policy]
```

- Order: Worker `agents-embed-powerbi` (always by `--name`; skipped with `--keep-worker`, which the docs stack wants), service
  (SYSADMIN), `AGENTS_POWERBI_INGRESS_POLICY` (only with `--drop-ingress-policy`), EAI, pool (`STOP ALL` first),
  `AGENTS_POWERBI_SVC` (and its PATs), `AGENTS_POWERBI_USER`, `AGENTS_POWERBI_DB`.
- The policy is unset from the `AGENTS_POWERBI_*` users that carry it before the drop. Any other user on it is reported and
  left; the drop then fails and the run exits non-zero. Report it; never unset a policy from another user.
- Before `DROP ROLE` the role's grants (agent, data, grantee users) are saved to `apps/powerbi/.teardown/AGENTS_POWERBI_USER.sql`
  (gitignored), the same as `bash scripts/role-grants.sh save --host powerbi --exclude-db AGENTS_POWERBI_DB`. If the save fails,
  the role is kept. After the re-install, `bash scripts/role-grants.sh replay --host powerbi`.
- Every step is idempotent; a failed step is reported, the rest run, and the script exits 1. Fix and re-run.
- Left in place: Cortex agents, `SUPERSTORE`, External OAuth integrations, Entra apps, the account policy and other hosts'
  objects. A security integration created only for Power BI is dropped by hand (`DROP SECURITY INTEGRATION IF EXISTS <name>;`,
  signs every viewer out; ask first).

### 4. Verify

- `bash apps/powerbi/scripts/teardown.sh plan --verify [--keep-worker] [--drop-ingress-policy]` exits 0 (pass the same flags as
  `down`, or the kept objects count as left).
- `SHOW COMPUTE POOLS` still lists the other hosts' pools; `SHOW ROLES LIKE 'AGENTS_%'` still lists their roles.
- The deleted reports and org visual are gone from Fabric; the kept ones still open.
- `apps/powerbi/.env` is unchanged. `SPCS_BASE`, `SPCS_PAT` and `POWERBI_EDGE_URL` are stale until the next install:
  `mint-svc-pat.sh --apply --replace` and `deploy-spcs.sh --create --update-env` rewrite them, and a rebuilt `.pbiviz` must be
  re-uploaded after a new edge.

## Known failure modes

- **`snow` fails with `250001`**: the laptop IP is blocked by the account network policy. Ask the user to connect the VPN;
  do not edit the account policy.
- **`DROP DATABASE` fails on the EAI**: drop `AGENTS_POWERBI_EAI` first (it references `SF_EGRESS` in the database).
- **`DROP SERVICE` as ACCOUNTADMIN fails or the service lingers**: SYSADMIN owns it; switch role.
- **Fabric `DELETE` returns 401/403**: the service principal lacks workspace Admin/Member, or the tenant blocks service
  principals for Fabric APIs. Ask the user to delete the item in the browser.
- **Reports still render the visual after the org visual is deleted**: Power BI caches it; reload the report. They then
  show *This visual is no longer available*, which is expected.
- **Next install (out of scope)**: [powerbi-deploy](../powerbi-deploy/SKILL.md); upload the new `.pbiviz` and re-add it
  in reports.
