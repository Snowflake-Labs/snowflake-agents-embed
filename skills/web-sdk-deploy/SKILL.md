---
name: web-sdk-deploy
version: "1.0"
description: >
  Installs, updates and troubleshoots the Snowflake Agents Web SDK (SPCS service, Cloudflare Worker
  edge serving /embed/ and /sdk.js, External OAuth integration, tenants) for any web page or ISV
  portal. Use when the user asks to install, deploy, update, switch auth or network mode, add a
  tenant or an embedding origin, rotate keys, or debug the Web SDK host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy the Snowflake Agents Web SDK

Canonical runbook: [docs/web-sdk/web-sdk-install.md](../../docs/web-sdk/web-sdk-install.md). Follow it; do not invent a
second one. SDK and token contract: [docs/web-sdk/sdk-api.md](../../docs/web-sdk/sdk-api.md). Errors:
[docs/web-sdk/web-sdk-troubleshooting.md](../../docs/web-sdk/web-sdk-troubleshooting.md) (W1 to W29), indexed in
[references/failures.md](references/failures.md).

## Hard rules

- Read only `apps/web-sdk/.env`. Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `WEB_SDK_SHARED_SECRET`, `EDGE_SESSION_SECRET`,
  `SNOWFLAKE_PRIVATE_KEY`, an embedder token or anything in `apps/web-sdk/.keys/`. Report keys as set or empty.
- Before any live write, say what it changes and its blast radius (which Snowflake account, which Cloudflare account), and wait
  for approval: SQL, `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `fill-secrets.sh --apply`, `deploy-spcs.sh`, `set-edge-secrets.sh`,
  `deploy-edge.sh`, the External OAuth integration. Read-only checks (`validate-env.sh --live`, `smoke-test.sh`, dry runs) still
  need a go-ahead the first time, because they call the account.
- Never modify an existing resource without the script's explicit flag (`--create`, `--apply`, `--restart`, `--force`,
  `--replace`, `--update-env`).
- Never touch a real person's network policy. Only `AGENTS_WEBSDK_SVC` (`set-svc-network-policy.sh`) is scripted. For a user's
  policy or anything account-level, show the SQL and its rollback, and let an admin run it.
- The edge PAT must have `ROLE_RESTRICTION = 'AGENTS_WEBSDK_USER'` and a restricted network policy.
- `ALLOWED_EMBED_ORIGINS` holds bare https origins only, never `*` or `null`. Never set `WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1` on a
  deployed edge. `keypair-service` needs `WEB_SDK_ALLOW_KEYPAIR=1`: confirm the user accepts one shared identity with no
  per-user history.
- An embedder signing key can assert any user and any tenant. Treat it as an admin credential; `dev-keygen.sh` keys are for
  dev only. Never commit `.env` values, `.keys/`, the VPC service id or a `wrangler.deploy.tmp.json`.
- Write-back stays default-deny: `WEB_SDK_ACTION_CEILING` ∩ the page's `allowedActions`. Widen the ceiling only when asked.
- Service owner is SYSADMIN; secrets and integrations are ACCOUNTADMIN. Containers run as `node`.

## Intent

| User asks | Go to |
|---|---|
| First install | Preflight, then install §4 steps 1 to 10 |
| Update code, an edge key, a container secret | install §5 table |
| Change auth mode | install §7, then §5 |
| `hybrid` / `privatelink` | [web-sdk-private-connectivity.md](../../docs/web-sdk/web-sdk-private-connectivity.md) |
| Add an embedding page origin | install §4 step 9 |
| Write-back, admin ceiling | install §9 |
| Add a tenant, ISV portal | install §13 |
| Rotate the PAT, signing key or secrets | install §11 |
| Try it locally | [examples/superstore-360/web-sdk](../../examples/superstore-360/web-sdk/README.md) (`local-stack.sh`, loopback only) |
| Self-hosted edge | [web-sdk-deploy-edge-node](../web-sdk-deploy-edge-node/SKILL.md) |
| Uninstall, e2e cleanup | [web-sdk-teardown](../web-sdk-teardown/SKILL.md) |
| An error | [references/failures.md](references/failures.md), then the W entry |

## Preflight

1. `bash apps/web-sdk/scripts/validate-env.sh`. It checks `.env` offline: the mode's keys, `ALLOWED_EMBED_ORIGINS`, tenant
   origins being a subset of it, and the shared secret length. Fix every `FAIL` before going on (W2).
2. Confirm the account: `snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ORGANIZATION_NAME()"`. Ask the user if it
   matches the account they mean. On a re-install, `validate-env.sh --live -c <conn>` also checks the role's agent and endpoint
   grants, that it reads no secret, and `AGENTS_WEBSDK_SVC`'s network policy.
3. Confirm the Cloudflare account: `npx wrangler whoami` from `packages/web-sdk-edge`.
4. Ask the auth mode if `.env` does not settle it. `embedder-jwt` (the user's backend signs a JWT per signed-in user) is the
   default; `oidc` passes the IdP's access token through; `pat` and `keypair-service` are one shared identity.

## Install outline (details in install §4)

1. `bootstrap-snowflake.sql` as ACCOUNTADMIN (idempotent).
2. `mint-svc-pat.sh` (plan, then `--apply`): the role-restricted PAT for `AGENTS_WEBSDK_SVC`, written to `SPCS_PAT`.
3. `set-svc-network-policy.sh` (dry run, then `--apply`). Re-run after the first 390422 to add the SPCS NAT /24 (W19,
   [spcs-nat.md](../../docs/spcs-nat.md)).
4. Set `WEB_SDK_EDGE_URL` to the planned Worker origin, then `fill-secrets.sh` (dry run, then `--apply`).
5. `deploy-spcs.sh --create`; it writes the ingress URL to `SPCS_BASE` and skips the smoke test until the edge exists.
6. `set-edge-secrets.sh --create`, `deploy-edge.sh --create`; check `WEB_SDK_EDGE_URL` (if it changed,
   `fill-secrets.sh --apply --restart`).
7. `embedder-jwt`: `create-oauth-integration.sh` then `--apply` creates `AGENTS_WEBSDK_EXTOAUTH` from `.env` (`--update` changes
   an existing one); `oidc`: the integration is the IdP's (install § 4 step 7). Push edge
   secrets and redeploy the edge.
8. Grant `AGENTS_WEBSDK_USER` (or the tenant roles) to the mapped users.
9. Add the page origin to `ALLOWED_EMBED_ORIGINS`, push and redeploy the edge, embed with `/sdk.js` or the npm package.
10. `validate-env.sh --live` (`/api/config` 200, or 401 without a user session in `embedder-jwt`/`oidc`), `CONN=<conn>
    smoke-test.sh` (service `READY` only with `CONN` or `SERVICE`; waits up to `SMOKE_WAIT_S`, default 120, for the edge), then a
    question from the embedding page (install §10).

Offline checks: `bash apps/web-sdk/scripts/tests/dry-run.sh`, `npm run check:seams`, `npm run e2e:web-sdk:pr`.

## Troubleshooting

Match the exact message in [references/failures.md](references/failures.md). For a symptom without a message, use the
troubleshooting doc's [diagnostics](../../docs/web-sdk/web-sdk-troubleshooting.md#3-diagnostics-not-errors): browser DevTools
(the frame's console and the `/session/*` calls), service logs, `wrangler tail` and `LOGIN_HISTORY`. Private path: WSPL1 to
WSPL4 and the shared PL1 to PL14.
