---
name: servicenow-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for ServiceNow: e2e stacks via teardown.sh, and the long-lived install
  (scoped app, JWT provider and keystore, UI Builder and portal placements, Worker or Node edge,
  SPCS service, Snowflake objects) via the install guide's runbook. Use when the user asks to tear
  down, wipe, uninstall or greenfield the ServiceNow host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Tear down Snowflake Agents for ServiceNow

Canonical runbook: [install § 12](../../docs/servicenow/servicenow-install.md#12-tear-down). Everything here is destructive.

## Rules

- Read only `apps/servicenow/.env`; never print secrets, OAuth tokens or JWTs.
- Before anything, confirm the target: `SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME();` and
  `SERVICENOW_INSTANCE_URL`. Ask the user to confirm both are the ones to wipe.
- Show the plan per stage (what is deleted, in which account, Cloudflare account or instance) and get explicit approval for each.
- Never drop what other hosts share: the agent and its tools, users' roles, a real person's network policy, or an OAuth client
  other tools use. Ask if `AGENTS_SN_USER` or the External OAuth integration is used elsewhere before dropping them.
- Uninstalling the scoped app drops `x_<scope>_action_log`; offer to export it first.
- Account-level SQL is shown with its effect; run it only after approval. `DROP USER AGENTS_SN_SVC` also drops its PATs.
- The user does browser-only steps themselves (UI Builder, Page Designer, the application uninstall if the script cannot).

## E2E stacks

`bash apps/servicenow/scripts/teardown.sh <external-oauth|snowflake-oauth|keypair-service|pat> plan` is read-only and lists each
object as exists or missing. After approval: `down --yes` (`--run ID` for a suffixed run, `--keep-worker` to keep the Worker).
Then `plan --verify`, which exits 1 if anything remains. It removes only `E2E_` objects, the e2e users and test records on the
instance, and refuses the shared install's names; it never touches the image repository, compute pool, `AGENTS_SN_SVC`, the
ingress policy (unless `--drop-ingress-policy`) or any PAT.

A PDI can also be released from the developer portal (**Manage instance → Release instance**), which wipes it.

## Long-lived install

Follow install § 12 in order:

1. **Instance.** The user removes the iFrame component or page variant in UI Builder and the *Snowflake Agents Chat* widget from
   portal pages. Then uninstall the scoped app (System Applications → My Company Applications), delete the JWT provider, the JWT
   keys record and the keystore that `setup-cert.sh` created, and deactivate the OAuth client if nothing else uses it.
2. **Edge.** `npx wrangler delete agents-embed-servicenow` from `packages/servicenow-edge` (add `--env privatelink` for a hybrid
   or privatelink install), or stop and remove the Node edge container.
3. **Snowflake.** First the ingress policy: `teardown.sh --drop-ingress-policy -c <conn>` (plan), then
   `teardown.sh down --yes --drop-ingress-policy -c <conn>`. It unsets the policy from `AGENTS_SN_SVC` and other `AGENTS_SN_*` or
   `SN_E2E_*` users, then drops it; it reports any other user and leaves it, and that user is the admin's call. Then save the
   role's grants: `bash scripts/role-grants.sh save --host servicenow --exclude-db AGENTS_SN_APP_DB -c <conn>` (to
   `apps/servicenow/.teardown/`, gitignored). Then, as ACCOUNTADMIN, the `DROP` list in install § 12 (service,
   `AGENTS_SN_EXTOAUTH`, `AGENTS_SN_OAUTH`, `AGENTS_SN_EAI`, `AGENTS_SN_SVC`, pool, database, role). Show it first. After a
   re-install, `bash scripts/role-grants.sh replay --host servicenow -c <conn>` restores the grants.
4. **Local.** Clear the secrets from `apps/servicenow/.env` and any `.env.node-edge`. Rotate anything that was ever exposed (for
   example an OAuth client secret or a PAT pasted in chat).

Afterwards: `SHOW SERVICES LIKE 'AGENTS_SN%' IN ACCOUNT;`, `npx wrangler deployments list --name agents-embed-servicenow`
(should fail), and a read-only `sys_scope` query for the scope (should return nothing).
