---
name: powerbi-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Power BI (Unofficial): the Fabric reports and org visual, the
  Cloudflare Worker or self-hosted Node edge, the SPCS service and the Snowflake objects
  bootstrap-dev-spcs.sql created. Power BI has no teardown script, so this is a manual runbook.
  Use when the user asks to tear down, wipe, uninstall or greenfield the Power BI visual or its stack.
user-invocable: true
allowed-tools:
  - read
  - bash
---

## What it does

Power BI has no `teardown.sh` and no e2e run stacks (names never carry `E2E_<RUN>`). There is one long-lived install
per account, so every step below is manual. Canonical steps: [powerbi-install.md § 10](../../docs/powerbi/powerbi-install.md#10-tear-down).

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

```sql
SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ROLE();       -- must be SNOWFLAKE_ACCOUNT from apps/powerbi/.env
SHOW SERVICES IN SCHEMA AGENTS_POWERBI_DB.PUBLIC;
SHOW COMPUTE POOLS LIKE 'AGENTS_POWERBI%';
SHOW EXTERNAL ACCESS INTEGRATIONS LIKE 'AGENTS_POWERBI%';
SHOW USERS LIKE 'AGENTS_POWERBI%';
SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER AGENTS_POWERBI_SVC;
SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER AGENTS_POWERBI_SVC;   -- names only; never the secret
SHOW NETWORK POLICIES LIKE '%POWERBI%';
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

### 2. Edge

- **Worker (confirm):** `cd packages/powerbi-edge && npx wrangler delete --name agents-embed-powerbi`. Always pass `--name`,
  never `--env privatelink` (that addresses another Worker name). Secrets (`SPCS_PAT`, `EDGE_SESSION_SECRET`, gateway keys) go
  with it. The next `set-edge-secrets.sh --create` and `deploy-edge.sh` recreate it under the same workers.dev host.
- **Node edge:** `docker stop` and `docker rm` the edge container, then remove its volume only on confirmation
  (see [powerbi-deploy-edge-node](../powerbi-deploy-edge-node/SKILL.md)). Mention the host and any TLS proxy; do not touch them.
- Never delete `agents-embed-teams`, `agents-embed-tableau`, `cowork-*` or any other host's Worker.

### 3. SPCS service (SYSADMIN)

```sql
DROP SERVICE IF EXISTS AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI;
```

For a partial teardown that only stops spend, prefer
`ALTER SERVICE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI SUSPEND;` and `ALTER COMPUTE POOL AGENTS_POWERBI_POOL SUSPEND;`
(resume with `RESUME`), and stop here.

### 4. Account objects (ACCOUNTADMIN, in this order)

1. **Network policy on the service user:** if step 0 shows one created only for Power BI, unset it from the user, then drop it.
   Detach only on confirmation; never a policy other users share.

   ```sql
   ALTER USER IF EXISTS AGENTS_POWERBI_SVC UNSET NETWORK_POLICY;
   DROP NETWORK POLICY IF EXISTS <powerbi-only-policy>;
   ```

   If the `DROP` fails, the error names the object still holding it; report it and continue.
2. **The service PAT** (ask first: the edge stops working):
   `ALTER USER AGENTS_POWERBI_SVC REMOVE PROGRAMMATIC ACCESS TOKEN <name>;`. Dropping the user in item 4 also removes it.
3. Any External OAuth security integration created only for Power BI (step 0): `DROP SECURITY INTEGRATION IF EXISTS <name>;`
   (signs every viewer out; ask first).
4. The objects `bootstrap-dev-spcs.sql` created, EAI before the database:

   ```sql
   DROP EXTERNAL ACCESS INTEGRATION IF EXISTS AGENTS_POWERBI_EAI;
   DROP COMPUTE POOL IF EXISTS AGENTS_POWERBI_POOL;
   DROP USER IF EXISTS AGENTS_POWERBI_SVC;    -- also removes its PATs
   DROP ROLE IF EXISTS AGENTS_POWERBI_USER;   -- also drops the agent and endpoint grants
   DROP DATABASE IF EXISTS AGENTS_POWERBI_DB; -- image repo, secrets, SF_EGRESS network rule
   ```

   `DROP ROLE` removes the role, not the agents it could use; Cortex agents and `SUPERSTORE` stay.

### 5. Verify

- `SHOW SERVICES LIKE 'AGENTS_POWERBI%' IN ACCOUNT`, `SHOW COMPUTE POOLS LIKE 'AGENTS_POWERBI%'`,
  `SHOW DATABASES LIKE 'AGENTS_POWERBI%'`, `SHOW USERS LIKE 'AGENTS_POWERBI%'`: empty for what was dropped.
- `SHOW COMPUTE POOLS` still lists the other hosts' pools; `SHOW ROLES LIKE 'AGENTS_%'` still lists their roles.
- `npx wrangler deployments list --name agents-embed-powerbi` fails (only if step 2 ran); other Workers still listed.
- The deleted reports and org visual are gone from Fabric; the kept ones still open.
- `apps/powerbi/.env` is unchanged. `SPCS_BASE` and `POWERBI_EDGE_URL` are stale until the next install; a rebuilt
  `.pbiviz` must be re-uploaded after a new edge.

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
