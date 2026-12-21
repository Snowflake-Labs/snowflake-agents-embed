---
name: jira-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for Jira (apps/jira/edge.Dockerfile), the
  alternative to the Cloudflare Worker. Use when the user asks to self-host the Jira edge or debug that container.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Self-hosted Node edge for Jira

Runbook context: [jira-install.md](../../docs/jira/jira-install.md) (step 8), [jira-private-connectivity.md](../../docs/jira/jira-private-connectivity.md)
and the shared [Node edge section](../../docs/private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge). Errors:
[jira-troubleshooting.md](../../docs/jira/jira-troubleshooting.md).

## Rules

- Read only `apps/jira/.env` and `apps/jira/.env.node-edge` (the Self-hosted Node edge section of `.env.example`, uncommented;
  untracked, `chmod 600`). Never print `SPCS_PAT`, `EDGE_SESSION_SECRET`, `JIRA_SHARED_SECRET` or `JIRA_OAUTH_PRIVATE_KEY`.
- Pass secrets with `--env-file`, never `-e KEY=value` or the command line.
- Confirm, with the blast radius, before building on a shared host, running or replacing a container, or redeploying the Forge app.
- The Dockerfile must `COPY` every shared package it uses and run as `USER node`; `python3 scripts/check-docker-copy.py` checks this.
- **The edge must be public.** Forge calls it from Atlassian's servers (`/session/forge`, `/api/jira/events`) and browsers call it
  for the stream. Terminate TLS in front of it. Its origin is `JIRA_EDGE_URL`, baked into the Forge manifest.
- It keeps no state (no volume). Never set `JIRA_ALLOW_TEST_FIT_ISSUER=1` on it; it refuses to start with `NODE_ENV=production`.

## Steps

1. `bash apps/jira/scripts/validate-env.sh`.
2. Fill `apps/jira/.env.node-edge`: `PUBLIC_ORIGIN` (= `JIRA_EDGE_URL`), `TRUSTED_PROXY_HOPS`, and the same `SPCS_BASE`, `SPCS_PAT`,
   `ALLOWED_ORIGIN`, `JIRA_AUTH_MODE`, `EDGE_SESSION_SECRET`, `JIRA_SHARED_SECRET`, `JIRA_FORGE_APP_ARI`,
   `JIRA_ALLOWED_INSTALLATIONS`, `JIRA_FORGE_ENVIRONMENTS`, `JIRA_BOT_TRIGGER`, `JIRA_PORTAL_AUTH_MODE` and (external-oauth)
   `JIRA_OAUTH_*` and `JIRA_USER_MAP` as `.env`.
3. Build from the repo root: `docker build -f apps/jira/edge.Dockerfile -t agents-jira-edge .`
4. Run: `docker run -d --name agents-jira-edge --restart unless-stopped -p 8080:8080 --env-file apps/jira/.env.node-edge agents-jira-edge`.
5. Verify through the public origin: `/healthz` 200, `/.well-known/jwks.json` 200 (external-oauth), an unauthenticated
   `/session/forge` POST 401, `/api/agents` without an Origin 403. With `JIRA_EDGE_URL` set to that origin, `smoke-test.sh` and
   `validate-env.sh --live` cover these.
6. If the origin changed: update `JIRA_EDGE_URL`, the integration issuer (`create-oauth-integration.sh --update --apply`) and the
   Forge app (`deploy-forge.sh --deploy`).

## Failures

- Container exits at start: `docker logs agents-jira-edge`. `Missing required environment: ...`, `EDGE_SESSION_SECRET must be at
  least 32 characters`, `JIRA_AUTH_MODE must be one of ...`, `JIRA_PORTAL_AUTH_MODE must be off or keypair-service` name the key.
- 403 on every panel call: `ALLOWED_ORIGIN` (J11). 401 on sign-in: J9.
- Bot silent: J18; Forge must reach the edge's public URL.
