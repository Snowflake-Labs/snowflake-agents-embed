---
name: web-sdk-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for the Snowflake Agents Web SDK
  (apps/web-sdk/edge.Dockerfile), the alternative to the Cloudflare Worker when the embedder cannot
  use a public Worker (for example NETWORK_MODE=privatelink without Workers VPC, or an internal
  portal). Use when the user asks to self-host the Web SDK edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Self-hosted Node edge for the Web SDK

Runbook context: [web-sdk-install.md](../../docs/web-sdk/web-sdk-install.md) (step 6),
[web-sdk-private-connectivity.md](../../docs/web-sdk/web-sdk-private-connectivity.md) and the shared
[Node edge section](../../docs/private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge). Errors:
[web-sdk-troubleshooting.md](../../docs/web-sdk/web-sdk-troubleshooting.md).

## Rules

- Read only `apps/web-sdk/.env` and `apps/web-sdk/.env.node-edge` (the Self-hosted Node edge section of `.env.example`, uncommented; untracked,
  `chmod 600`). Never print `SPCS_PAT`, `EDGE_SESSION_SECRET` or `WEB_SDK_SHARED_SECRET`.
- Pass secrets with `--env-file`, never `-e KEY=value` or the command line.
- Confirm, with the blast radius, before building on a shared host, or running or replacing a container.
- The Dockerfile must `COPY` every shared package it uses and run as `USER node`; `python3 scripts/check-docker-copy.py` checks
  this. The image builds and serves `/embed/` and `/sdk.js` itself.
- The edge keeps no state (no volume). The `jti` replay cache is in memory, per container: with several replicas it is best
  effort, so keep token lifetimes short. Embedding pages' browsers must reach its https origin; terminate TLS in front of it.
- Never set `WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1` on a deployed edge.

## Steps

1. `bash apps/web-sdk/scripts/validate-env.sh`.
2. Fill `apps/web-sdk/.env.node-edge`: `PUBLIC_ORIGIN` (the https origin pages reach), `TRUSTED_PROXY_HOPS` (proxies that append
   `X-Forwarded-For`), and the same `SPCS_BASE`, `SPCS_PAT`, `ALLOWED_EMBED_ORIGINS`, `WEB_SDK_AUTH_MODE`, `EDGE_SESSION_SECRET`,
   tenants and mode keys as `.env`. In `privatelink`, `SPCS_BASE` is the private ingress URL and the host must resolve it. With
   `WEB_SDK_JWT_JWKS_URL` or `oidc`, the host needs outbound https to the JWKS or discovery URL.
3. Build from the repo root: `docker build -f apps/web-sdk/edge.Dockerfile -t agents-websdk-edge .`
4. Run: `docker run -d --name agents-websdk-edge --restart unless-stopped -p 8080:8080 --env-file apps/web-sdk/.env.node-edge agents-websdk-edge`.
5. Verify through the public origin: `/healthz` 200, `/session/info` names the mode, `/sdk.js` 200, unauthenticated
   `/api/agents` 401 or 403, `/api/token` 404, and `/embed/` sends CSP `frame-ancestors` with your origins. With
   `WEB_SDK_EDGE_URL` set to that origin, `smoke-test.sh` and `validate-env.sh --live` cover these (`--live` warns and skips the Worker
   secret check).
6. Set `WEB_SDK_EDGE_URL` to the origin and run `fill-secrets.sh --apply --restart` (after approval), so the container accepts
   the edge. Point the embedding pages' `edgeUrl` (or `<script src>`) at it.

## Failures

- Container exits at start: `docker logs agents-websdk-edge`. The messages are in W6 (`EDGE_SESSION_SECRET must be at least 32
  characters`, `ALLOWED_EMBED_ORIGINS must list at least one https parent origin`, a bad `WEB_SDK_AUTH_MODE`, tenants). A
  module-not-found error means a missing `COPY`; a missing `/embed/` means the assemble step did not run in the image.
- Blank frame or `refused to connect`: the page origin is not in `ALLOWED_EMBED_ORIGINS` (W12).
- 403 at sign-in: the page origin or tenant does not match (W13, W18).
- Wrong client IPs in logs or rate limits: `TRUSTED_PROXY_HOPS` does not match the proxies in front.
- Private path: PL2 (DNS), PL3 (ingress rejects the edge) and PL7 in the shared guide.

Rotating a secret: edit both env files, re-run step 4 (`docker rm -f` the old container first, after approval).
