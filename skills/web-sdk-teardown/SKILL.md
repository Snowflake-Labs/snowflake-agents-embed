---
name: web-sdk-teardown
version: "1.0"
description: >
  Tears down the Snowflake Agents Web SDK: e2e stacks via teardown.sh, and the long-lived install
  (embedding pages, Worker or Node edge, SPCS service, External OAuth integration, tenant roles,
  Snowflake objects) via the install guide's runbook. Use when the user asks to tear down, wipe,
  uninstall or greenfield the Web SDK host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Tear down the Snowflake Agents Web SDK

Canonical runbook: [install § 12](../../docs/web-sdk/web-sdk-install.md#12-tear-down). Everything here is destructive.

## Rules

- Read only `apps/web-sdk/.env`; never print secrets, keys or tokens.
- Before anything, confirm the target: `SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME();` and `npx wrangler whoami`.
  Ask the user to confirm both are the ones to wipe.
- Show the plan per stage (what is deleted, in which Snowflake or Cloudflare account) and get explicit approval for each.
- Never drop what other hosts share: the agent and its tools, users' roles, a real person's network policy. Ask whether
  `AGENTS_WEBSDK_USER`, a tenant role or the External OAuth integration is used elsewhere before dropping it.
- Account-level SQL is shown with its effect; run it only after approval. `DROP USER AGENTS_WEBSDK_SVC` also drops its PATs.

## E2E stacks

`bash apps/web-sdk/scripts/teardown.sh <embedder-jwt|oidc|keypair-service|pat> plan` is read-only and lists each object as
exists or missing. After approval: `down --yes` (`--run ID` for a suffixed run, `--keep-worker` to keep the Worker). Then
`plan --verify`, which exits 1 if anything remains. It removes only `E2E_` objects and refuses the shared install's names; it
never touches the image repository, compute pool, `AGENTS_WEBSDK_SVC`, `AGENTS_WEBSDK_EXTOAUTH`, the ingress policy (unless
`--drop-ingress-policy`) or any PAT.

## Long-lived install

Follow install § 12 in order:

1. **Pages.** Remove the SDK (`/sdk.js` tag, `mount()` call or component) from every embedding page, so users see no broken frame.
2. **Edge.** `npx wrangler delete --name agents-embed-web-sdk` from `packages/web-sdk-edge` (add `--env privatelink` for a
   hybrid or privatelink install), or stop and remove the Node edge container (`docker rm -f agents-websdk-edge`).
3. **Snowflake.** First the ingress policy: `teardown.sh --drop-ingress-policy -c <conn>` (plan), then
   `teardown.sh down --yes --drop-ingress-policy -c <conn>`. It unsets the policy from `AGENTS_WEBSDK_SVC` and other
   `AGENTS_WEBSDK_*` users (the demo user `AGENTS_WEBSDK_DEMO_USER`, e2e users), then drops it; it reports any other user and
   leaves it, and that user is the admin's call. Then save the role's grants:
   `bash scripts/role-grants.sh save --host web-sdk --exclude-db AGENTS_WEBSDK_APP_DB -c <conn>` (to `apps/web-sdk/.teardown/`,
   gitignored; `--role` for each tenant role). Then, as ACCOUNTADMIN, the `DROP` list in install § 12 (service,
   `AGENTS_WEBSDK_EXTOAUTH`, `AGENTS_WEBSDK_EAI`, `AGENTS_WEBSDK_SVC`, pool, database, role) and each tenant role from install
   § 13. Show it first. After a re-install, `bash scripts/role-grants.sh replay --host web-sdk -c <conn>` restores the grants.
4. **Local.** Clear the secrets from `apps/web-sdk/.env` and any `.env.node-edge`, and delete `apps/web-sdk/.keys/`. Rotate
   anything that was ever exposed, and retire the embedder signing key on the embedder's backend: it is still trusted by any
   other integration that lists its public key.

Afterwards: `SHOW SERVICES LIKE 'AGENTS_WEBSDK%' IN ACCOUNT;`, `SHOW SECURITY INTEGRATIONS LIKE 'AGENTS_WEBSDK%';` and
`npx wrangler deployments list --name agents-embed-web-sdk` (should fail).
