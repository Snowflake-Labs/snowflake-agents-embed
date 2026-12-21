---
name: salesforce-deploy-edge-node
version: "1.1"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for Salesforce
  (apps/salesforce/edge.Dockerfile), the alternative to the Cloudflare Worker when the org cannot
  use a public Worker (for example NETWORK_MODE=privatelink without Workers VPC). Use when the user
  asks to self-host the Salesforce edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Self-hosted Node edge for Salesforce

Runbook context: [salesforce-install.md](../../docs/salesforce/salesforce-install.md) (step 6),
[salesforce-private-connectivity.md](../../docs/salesforce/salesforce-private-connectivity.md) and the shared
[Node edge section](../../docs/private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge). Errors:
[salesforce-troubleshooting.md](../../docs/salesforce/salesforce-troubleshooting.md).

## Rules

- Read only `apps/salesforce/.env` and `apps/salesforce/.env.node-edge` (the Self-hosted Node edge section of `.env.example`, uncommented; untracked,
  `chmod 600`). Never print `SPCS_PAT`, `EDGE_SESSION_SECRET`, `SALESFORCE_SHARED_SECRET` or `SALESFORCE_JWT_PUBLIC_KEY`.
- Pass secrets with `--env-file`, never `-e KEY=value` or the command line.
- Confirm, with the blast radius, before building on a shared host, running or replacing a container, or changing the org
  (`deploy-sfdc.sh`).
- The Dockerfile must `COPY` every shared package it uses and run as `USER node`; `python3 scripts/check-docker-copy.py` checks
  this.
- The edge serves no pages and keeps no state (no volume needed). Users' browsers must reach its https origin, and that origin
  must be in the org's CSP Trusted Site (`SALESFORCE_EDGE_URL`, then `deploy-sfdc.sh`). Terminate TLS in front of it.

## Steps

1. `bash apps/salesforce/scripts/validate-env.sh`.
2. Fill `apps/salesforce/.env.node-edge`: `PUBLIC_ORIGIN` (the https origin users reach), `TRUSTED_PROXY_HOPS` (proxies that append
   `X-Forwarded-For`), and the same `SPCS_BASE`, `SPCS_PAT`, `ALLOWED_ORIGIN`, `SALESFORCE_AUTH_MODE`, `EDGE_SESSION_SECRET` and
   mode keys as `.env`. In `privatelink`, `SPCS_BASE` is the private ingress URL and the host must resolve it.
3. Build from the repo root: `docker build -f apps/salesforce/edge.Dockerfile -t agents-salesforce-edge .`
4. Run: `docker run -d --name agents-salesforce-edge --restart unless-stopped -p 8080:8080 --env-file apps/salesforce/.env.node-edge agents-salesforce-edge`.
5. Verify through the public origin: `/healthz` 200, unauthenticated `/api/agents` 401 or 403, `/api/token` 404, a bad
   `/session/jwt` 400 or 401. With `SALESFORCE_EDGE_URL` set to that origin, `smoke-test.sh` and `validate-env.sh --live` cover
   these (`--live` skips the Worker secret check).
6. Set `SALESFORCE_EDGE_URL` to the origin and run `deploy-sfdc.sh --dry-run`, then `deploy-sfdc.sh`.

## Failures

- Container exits at start: `docker logs agents-salesforce-edge`. `Missing required environment: ...`,
  `EDGE_SESSION_SECRET must be at least 32 characters` or a bad `SALESFORCE_AUTH_MODE` name the key. A module-not-found error
  means a missing `COPY`.
- 403 from the edge: `ALLOWED_ORIGIN` is not the Visualforce origin (S12).
- Wrong client IPs in logs or rate limits: `TRUSTED_PROXY_HOPS` does not match the proxies in front.
- Private path: PL2 (DNS), PL3 (ingress rejects the edge) and PL7 in the shared guide.

Rotating a secret: edit both env files, re-run step 4 (`docker rm -f` the old container first, after approval).
