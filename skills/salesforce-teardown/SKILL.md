---
name: salesforce-teardown
version: "1.1"
description: >
  Tears down Snowflake Agents for Salesforce: e2e stacks via teardown.sh, scratch orgs, and the
  long-lived install (org metadata, Worker or Node edge, SPCS service, Snowflake objects) via the
  install guide's runbook. Use when the user asks to tear down, wipe, uninstall or greenfield the
  Salesforce host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Tear down Snowflake Agents for Salesforce

Canonical runbook: [install § 12](../../docs/salesforce/salesforce-install.md#12-tear-down). Everything here is destructive.

## Rules

- Read only `apps/salesforce/.env`; never print secrets or sf tokens.
- Before anything, confirm the target: `SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME();` and
  `sf org display -o "$SF_ORG_ALIAS"` (instance URL and username only). Ask the user to confirm both are the ones to wipe.
- Show the plan per stage (what is deleted, in which account, Cloudflare account or org) and get explicit approval for each.
- Never drop what other hosts share: the agent and its tools, users' roles, a real person's network policy or Federation ID.
  Ask if `AGENTS_SFDC_USER` or the External OAuth integration is used elsewhere before dropping them.
- Account-level SQL is shown with its effect; run it only after approval. `DROP USER AGENTS_SFDC_SVC` also drops its PATs.
- The user runs any `sf org login web` themselves with `!`.

## E2E stacks

`bash apps/salesforce/scripts/teardown.sh <external-oauth|keypair-service|pat> plan` is read-only and lists each object as
exists or missing. After approval: `down --yes` (`--run ID` for a suffixed run, `--keep-worker` to keep the Worker). Then
`plan --verify`, which exits 1 if anything remains. It removes only `E2E_` objects and refuses the shared install's names; it
never touches the image repository, compute pool, `AGENTS_SFDC_SVC` or any PAT, and the ingress policy only with
`--drop-ingress-policy` (not for an e2e cleanup).

Scratch org: `sf org delete scratch -o <alias>` removes the whole org.

## Long-lived install

Follow install § 12 in order:

1. **Org.** Remove the component from every Lightning page, unassign **Snowflake Agents User**, then
   `sf project delete source -o "$SF_ORG_ALIAS" --source-dir apps/salesforce/force-app --no-prompt`. The user deletes the
   certificate `SnowflakeAgentsCert` in Setup (the CLI cannot).
2. **Edge.** `npx wrangler delete agents-embed-salesforce` from `packages/salesforce-edge` (add `--env privatelink` for a
   hybrid or privatelink install), or stop and remove the Node edge container.
3. **Snowflake.**
   1. The ingress policy first: `bash apps/salesforce/scripts/teardown.sh --drop-ingress-policy` (plan), then
      `down --yes --drop-ingress-policy`. It unsets `AGENTS_SFDC_INGRESS_POLICY` from `AGENTS_SFDC_*` users only and stops if
      anyone else carries it ([docs/spcs-nat.md](../../docs/spcs-nat.md#tear-down)); report that user, never unset it yourself.
   2. Back up the role: `bash scripts/role-grants.sh save --host salesforce --exclude-db AGENTS_SFDC_APP_DB` (writes
      `apps/salesforce/.teardown/AGENTS_SFDC_USER.sql`, gitignored). Do not drop the role if this fails.
   3. As ACCOUNTADMIN, the `DROP` list in install § 12 (service, `AGENTS_SFDC_EXTOAUTH`, `AGENTS_SFDC_EAI`, `AGENTS_SFDC_SVC`,
      pool, database, role). Show it first.
   4. After a re-install: `bash scripts/role-grants.sh replay --host salesforce`.
4. **Local.** Clear the secrets from `apps/salesforce/.env` and any `.env.node-edge`. Rotate anything that was ever exposed
   (for example an old `Session_Secret__c` or a PAT pasted in chat).

Afterwards: `SHOW SERVICES LIKE 'AGENTS_SFDC%' IN ACCOUNT;`, `npx wrangler deployments list --name agents-embed-salesforce`
(should fail), and `sf org list metadata -o "$SF_ORG_ALIAS" -m LightningComponentBundle` (read-only; `snowflakeAgentChat` should be gone).
