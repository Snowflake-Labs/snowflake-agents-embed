---
name: powerbi-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for Power BI
  (apps/powerbi/edge.Dockerfile), the alternative to the Cloudflare Worker when the visual's
  users cannot reach a public Worker (NETWORK_MODE=privatelink). Use when the user asks to
  self-host the Power BI edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy the self-hosted Power BI Node edge

Canonical runbook: [docs/powerbi/powerbi-install.md](../../docs/powerbi/powerbi-install.md) §6. Do not invent a second one. The edge serves no static assets (the bundle ships inside the `.pbiviz`); it only proxies `/api/*` and serves `/token/exchange` and `/healthz`.

## Rules

- The env file holds `SPCS_PAT`, `EDGE_SESSION_SECRET` and (shared-secret mode) `POWERBI_SHARED_SECRET`. Keep it `0600`, never print or commit it, never use the real `apps/powerbi/.env` without the user's say.
- Confirm before `docker run`, `docker stop` or removing volumes. Do not prune images without asking.
- Never run as root. The image runs as `node`.
- Ingress to SPCS is `Authorization: Snowflake Token="<PAT>"`. In privatelink set `SPCS_BASE` to `https://<privatelink_ingress_url>`.
- The `.pbiviz` `WebAccess` privilege must list this edge's origin, and it must be HTTPS (TLS-terminating proxy in front). Browser requests carry `Origin: null`.
- Key `.pbiviz` secrets (`POWERBI_SHARED_SECRET`) are embedded in the file; reuse existing values when migrating from the Worker.

## Steps

1. Build from the repo root: `docker build -f apps/powerbi/edge.Dockerfile -t agents-powerbi-edge .`
2. Write the env file: `PUBLIC_ORIGIN`, `TRUSTED_PROXY_HOPS`, `SPCS_BASE`, `SPCS_PAT`, `EDGE_SESSION_SECRET`, plus `POWERBI_SHARED_SECRET` or the Entra keys (`AZURE_TENANT_ID`, `OBO_CLIENT_ID`, `OBO_CLIENT_SECRET`, `SNOWFLAKE_SCOPE`, `ENTRA_AUDIENCE_URI`, `ENTRA_ALLOWED_CLIENT_IDS`, `ENTRA_REQUIRED_SCOPE`).
3. Run hardened (read-only rootfs, dropped caps) behind the TLS proxy.
4. Rebuild the visual against that origin: `POWERBI_EDGE_URL=https://<host> apps/powerbi/scripts/package-visual.sh`, then re-upload to the org store.
5. Verify: `/healthz` returns ok, unauthenticated `/api/agents` is 401/403, `/api/token` is 404.

## Failures

| Symptom | Likely cause |
|---|---|
| `Missing PUBLIC_ORIGIN` | Env file lacks it (step 2) |
| `Missing required environment` | `SPCS_BASE` / `SPCS_PAT` unset |
| `Refusing to run ... as root` | `--user 0` was set |
| Visual request blocked | Edge origin not in the `.pbiviz` `WebAccess`; rebuild |
| 302 from upstream | Edge sending `Bearer` instead of `Snowflake Token=` |
| Wrong client IP / rate limits | `TRUSTED_PROXY_HOPS` mismatch |
