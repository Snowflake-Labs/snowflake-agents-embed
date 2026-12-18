---
name: servicenow-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for ServiceNow
  (apps/servicenow/edge.Dockerfile), which serves the /embed/ SPA and proxies to SPCS, as the
  alternative to the Cloudflare Worker (for example NETWORK_MODE=privatelink without Workers VPC).
  Use when the user asks to self-host the ServiceNow edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Self-hosted Node edge for ServiceNow

Runbook context: [servicenow-install.md](../../docs/servicenow/servicenow-install.md) (step 6),
[servicenow-private-connectivity.md](../../docs/servicenow/servicenow-private-connectivity.md) and the shared
[Node edge section](../../docs/private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge). Errors:
[servicenow-troubleshooting.md](../../docs/servicenow/servicenow-troubleshooting.md).

## Rules

- Read only `apps/servicenow/.env` and `apps/servicenow/.env.node-edge` (the Self-hosted Node edge section of `.env.example`,
  uncommented; untracked, `chmod 600`). Never print `SPCS_PAT`, `EDGE_SESSION_SECRET`, `SERVICENOW_SHARED_SECRET` or
  `SERVICENOW_JWT_PUBLIC_KEY`.
- Pass secrets with `--env-file`, never `-e KEY=value` or the command line.
- Confirm, with the blast radius, before building on a shared host, running or replacing a container, or changing the instance
  (`deploy-sn.sh --update`).
- The Dockerfile must `COPY` every shared package it uses and run as `USER node`; `python3 scripts/check-docker-copy.py` checks
  this. The image carries the built SPA under `dist/embed/`.
- The edge keeps no state (no volume needed). Users' browsers must reach its https origin, and the instance origin must be in
  `ALLOWED_ORIGIN` (it becomes CSP `frame-ancestors` on `/embed/`). Terminate TLS in front of it.

## Steps

1. `bash apps/servicenow/scripts/validate-env.sh`.
2. Fill `apps/servicenow/.env.node-edge`: `PUBLIC_ORIGIN` (the https origin users reach), `TRUSTED_PROXY_HOPS` (proxies that append
   `X-Forwarded-For`), and the same `SPCS_BASE`, `SPCS_PAT`, `ALLOWED_ORIGIN`, `SERVICENOW_AUTH_MODE`, `EDGE_SESSION_SECRET` and
   mode keys (`SERVICENOW_JWT_*` for `external-oauth`, `SERVICENOW_SHARED_SECRET` for service modes) as `.env`. In
   `privatelink`, `SPCS_BASE` is the private ingress URL and the host must resolve it.
3. Build from the repo root: `docker build -f apps/servicenow/edge.Dockerfile -t agents-servicenow-edge .`
4. Run: `docker run -d --name agents-servicenow-edge --restart unless-stopped -p 8080:8080 --env-file apps/servicenow/.env.node-edge agents-servicenow-edge`.
5. Verify through the public origin: `/healthz` 200, `/embed/` 200 with `frame-ancestors` listing the instance, `/session/info`
   200, unauthenticated `/api/agents` 401 or 403, `/api/token` 404. With `SERVICENOW_EDGE_URL` set to that origin, `smoke-test.sh`
   and `validate-env.sh --live` cover these (`--live` skips the Worker secret check).
6. Set `SERVICENOW_EDGE_URL` to the origin and run `deploy-sn.sh --update` so `x_<scope>.edge_url` points the bridge page at it.

## Failures

- Container exits at start: `docker logs agents-servicenow-edge`. `Missing required environment: ...`,
  `EDGE_SESSION_SECRET must be at least 32 characters`, `ALLOWED_ORIGIN must list at least one https ServiceNow instance origin`,
  `external-oauth needs SERVICENOW_JWT_PUBLIC_KEY, ...` or a bad `SERVICENOW_AUTH_MODE` name the key. A module-not-found error
  means a missing `COPY`.
- `/embed/` answers `servicenow edge assets not built`: the image was built without the SPA (N12).
- 403 at sign-in: `ALLOWED_ORIGIN` is not the framing instance origin (N13).
- Wrong client IPs in logs or rate limits: `TRUSTED_PROXY_HOPS` does not match the proxies in front.
- Private path: PL2 (DNS), PL3 (ingress rejects the edge) and PL7 in the shared guide.

Rotating a secret: edit both env files, re-run step 4 (`docker rm -f` the old container first, after approval).
