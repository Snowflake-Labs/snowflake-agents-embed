---
name: sap-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for SAP (apps/sap/edge.Dockerfile), which serves the
  /embed/ SPA and proxies to SPCS, as the alternative to the Cloudflare Worker (for example NETWORK_MODE=privatelink without
  Workers VPC). Use when the user asks to self-host the SAP edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Self-hosted Node edge for SAP

Runbook context: [sap-install.md](../../docs/sap/sap-install.md) and the shared
[Node edge section](../../docs/private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge). Errors:
[sap-troubleshooting.md](../../docs/sap/sap-troubleshooting.md).

## Rules

- Read only `apps/sap/.env` and `apps/sap/.env.node-edge` (the Self-hosted Node edge section of `.env.example`, uncommented;
  untracked, `chmod 600`). Never print `SPCS_PAT`, `EDGE_SESSION_SECRET`, `SAP_SHARED_SECRET` or `SAP_OAUTH_PRIVATE_KEY`.
- Pass secrets with `--env-file`, never `-e KEY=value` or the command line.
- Confirm, with the blast radius, before building on a shared host or running or replacing a container.
- The Dockerfile must `COPY` every shared package it uses and run as `USER node`; `python3 scripts/check-docker-copy.py` checks this.
- The edge keeps no state. Users' browsers must reach its https origin, and the SAP origin must be in `ALLOWED_ORIGIN` (it becomes
  CSP `frame-ancestors` on `/embed/`). Terminate TLS in front of it.

## Steps

1. `bash apps/sap/scripts/validate-env.sh`.
2. Fill `apps/sap/.env.node-edge`: `PUBLIC_ORIGIN`, `TRUSTED_PROXY_HOPS`, and the same `SPCS_BASE`, `SPCS_PAT`, `ALLOWED_ORIGIN`,
   `SAP_AUTH_MODE`, `EDGE_SESSION_SECRET` and mode keys (`SAP_JWT_ISSUERS`, `SAP_JWT_AUDIENCE`, `SAP_USER_MAP`, `SAP_OAUTH_*` for
   `external-oauth`; `SAP_SHARED_SECRET` for service modes) as `.env`.
3. `docker build -f apps/sap/edge.Dockerfile -t agents-sap-edge .`
4. `docker run -d --name agents-sap-edge --restart unless-stopped -p 8080:8080 --env-file apps/sap/.env.node-edge agents-sap-edge`.
5. Verify through the public origin: `/healthz` 200, `/embed/` 200 with `frame-ancestors` listing the SAP origin, `/session/info` 200,
   other paths `frame-ancestors 'none'`, unauthenticated `/api/agents` 401. `smoke-test.sh` with `SAP_EDGE_URL` set covers these.
6. Point the SAP system at it: set `SAP_EDGE_URL` and update the `EDGE_ORIGIN` row in `ZSFAGENTS_CFG`.

## Failures

- Container exits at start: `docker logs agents-sap-edge`. `ALLOWED_ORIGIN must list at least one https SAP origin`,
  `SAP_JWT_ISSUERS must be a JSON object of issuers with keys`, a short `EDGE_SESSION_SECRET` or a bad `SAP_AUTH_MODE` name the key.
  A module-not-found error means a missing `COPY`.
- 401 at `/session/jwt`: the certificate is not pinned or rotated (`setup-pse.sh --write`).
- Wrong client IPs in logs or rate limits: `TRUSTED_PROXY_HOPS` does not match the proxies in front.
