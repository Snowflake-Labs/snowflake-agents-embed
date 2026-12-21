---
name: powerbi-deploy
version: "1.0"
description: >
  Installs, deploys, packages and troubleshoots Snowflake Agents for Power BI (SPCS service,
  Cloudflare Worker edge, .pbiviz org-store visual). Use when the user asks to deploy, update,
  package or debug the Power BI custom visual host.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy Snowflake Agents for Power BI

Canonical runbook: [docs/powerbi/powerbi-install.md](../../docs/powerbi/powerbi-install.md). Do not invent a second one. Failure catalog: [references/failures.md](references/failures.md).

## Hard rules

- Read only `apps/powerbi/.env`. Never print `SPCS_PAT`, `SNOWFLAKE_PAT`, `POWERBI_SHARED_SECRET`, `OBO_CLIENT_SECRET`, `EDGE_SESSION_SECRET` or any `PBI_*` value.
- Confirm before: running SQL against Snowflake, `fill-dev-secrets.sh`, `mint-svc-pat.sh --apply`, `set-svc-network-policy.sh --apply`, `deploy-spcs.sh`, `set-edge-secrets.sh`, `deploy-edge.sh`, any tenant-side action (org-store upload, tenant settings), and anything destructive.
- Never modify an existing resource without the script's explicit flag (`--update`, `--create`, `--update-env`, `--apply`, `--replace`).
- State the known limitation up front: the AAD auth API does not work for private org-store visuals. `shared-secret` is the recommended default; an org-store install must use it (service PAT only, `ROLE_RESTRICTION`, restricted network policy, secret embedded in the .pbiviz).
- Service owner is SYSADMIN. Containers run as `node`, not root.

## Steps

1. Preflight: `apps/powerbi/scripts/validate-env.sh [--live]` (read-only; `--live` checks the account, the role's agent and secret grants and the service user's policy).
2. First install, in order: `bootstrap-dev-spcs.sql` (ACCOUNTADMIN; the user runs it), `fill-dev-secrets.sh` (applies the `CONFIG` secrets, confirm first), `mint-svc-pat.sh` then `--apply` (`AGENTS_POWERBI_INGRESS_PAT`, `ROLE_RESTRICTION = 'AGENTS_POWERBI_USER'`, written to `.env` as `SPCS_PAT`, never printed), `deploy-spcs.sh --create` (needs Docker; creates the service as SYSADMIN, grants its endpoint role and writes `SPCS_BASE`; an older `SPCS_BASE` from a dropped service is replaced), then `set-svc-network-policy.sh [--nat-cidr <pool NAT /24>]` and `--apply` (confirm first; see [docs/spcs-nat.md](../../docs/spcs-nat.md) for the NAT range; skipping it gives `390422`).
3. Update: `deploy-spcs.sh [--no-build] [--update] [--update-env]` (needs Docker; rolls the existing service onto the new digest; a missing service says to use `--create`).
4. Edge: `set-edge-secrets.sh [--create] [--privatelink]` then `deploy-edge.sh --public|--privatelink` (Worker `agents-embed-powerbi`; run Wrangler from `packages/powerbi-edge`). Always redeploy after changing secrets.
5. Package: set `POWERBI_EDGE_URL`, run `package-visual.sh` (bundle ~1.5 MiB; it warns on shared-secret builds). Rebuild whenever the edge URL or secret changes.
6. Upload `snowflakeAgents.pbiviz` to the org store (admin portal; manual, user performs it).
7. Verify: `smoke-test.sh` (edge probes only; `deploy-spcs.sh` does not run it). Check READY with `snow sql -c <conn> -q "SELECT SYSTEM\$GET_SERVICE_STATUS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI')"`.

## Verify

| Check | Expected |
|---|---|
| `GET /healthz` on edge | 200 (Node edge) or 404 (Worker) |
| Unauthenticated `/api/agents` | 401 or 403 |
| `/token/exchange` with bad token | 400 or 401 |
| `/api/token` | 404 |
| Preflight with `Origin: null` | CORS allowed |
| Service | `READY` |

## Self-hosted edge

Use [powerbi-deploy-edge-node](../powerbi-deploy-edge-node/SKILL.md).

## Tear down

Only if the user asks. Use [powerbi-teardown](../powerbi-teardown/SKILL.md).
