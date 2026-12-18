---
name: slack-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for Slack
  (apps/slack/edge.Dockerfile), the alternative to the Cloudflare Worker when the edge
  must run on infrastructure you control. Use when the user asks to self-host the Slack
  edge or debug that container failing to start.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy the self-hosted Slack Node edge

Canonical runbook: [docs/slack/slack-install.md Appendix A](../../docs/slack/slack-install.md#appendix-a-self-hosted-node-edge). Do not
invent a second one. The edge receives Slack webhooks, runs account linking and serves the web SPA; account links live in
SQLite under `DATA_DIR` (default `/data`). Failure catalog:
[slack-deploy/references/failures.md](../slack-deploy/references/failures.md).

## Hard rules

- Scripts read only `apps/slack/.env`; the container reads only its own env file.
- **Live steps touch shared Snowflake, Cloudflare and the Slack workspace, so ask first:** `docker run`, `docker stop`,
  removing the volume, `create-app.sh --update`, any network policy or OAuth integration change, and the live e2e projects.
- The env file holds `SPCS_PAT`, `SLACK_SIGNING_SECRET`, `SLACK_CLIENT_SECRET`, `SLACK_SHARED_SECRET`, `EDGE_SESSION_SECRET`,
  `BOT_LINK_SECRET` and OAuth client secrets. Keep it `0600`; never print it. **Never commit rendered values or secrets.**
- Never run as root (the image runs as `node`). Do not prune images without asking.
- `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET` and `SLACK_SHARED_SECRET` must be at least 32 characters. The per-user modes need
  `BOT_LINK_SECRET`. Reuse the Worker's values when migrating so sessions survive; Worker KV links do not move to SQLite, so
  users sign in again.
- `SLACK_AUTH_MODE` must match the build arg `VITE_SLACK_AUTH_MODE`.
- The service user's policy `AGENTS_SLACK_INGRESS_POLICY` must allow the IP Snowflake sees from this host. Read
  `client_ip` from `LOGIN_HISTORY`; `set-svc-network-policy.sh` adds only Cloudflare ranges and the NAT /24 by default.
  Show the SQL and wait for approval; never edit the account policy.
- Slack must reach the edge over public HTTPS: put a TLS proxy in front and set `TRUSTED_PROXY_HOPS`.

## Preflight

Read-only, from the repo root:

```bash
command -v docker && docker info >/dev/null
snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME()"   # the account that hosts AGENTS_SLACK
snow sql -c <conn> -q "SHOW SERVICES LIKE 'AGENTS_SLACK' IN SCHEMA AGENTS_SLACK_APP_DB.PUBLIC"   # READY
```

The service must be deployed (slack-deploy Steps 1 to 8) and `SPCS_BASE` known.

## Steps

1. Build: `docker build -f apps/slack/edge.Dockerfile --build-arg VITE_SLACK_AUTH_MODE=<mode> -t agents-slack-edge .`
2. Write the env file from the Self-hosted Node edge section of `apps/slack/.env.example`: `PUBLIC_ORIGIN`, `EDGE_PUBLIC_URL`, `ALLOWED_ORIGIN`,
   `SPCS_BASE`, `SPCS_PAT`, `SLACK_AUTH_MODE`, `SLACK_SIGNING_SECRET`, `SLACK_TEAM_ID`, `SLACK_CLIENT_ID`,
   `SLACK_CLIENT_SECRET`, `SLACK_SHARED_SECRET`, `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET`, plus the `SNOWFLAKE_OAUTH_*` or
   `EXTERNAL_OAUTH_*` keys for the per-user modes.
3. Run hardened, with a persistent volume:
   `docker run -d --name slack-edge --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp -v slack-edge-data:/data --env-file edge.env -p 8080:8080 agents-slack-edge`
4. Point Slack and Snowflake at the new origin: set `EDGE_PUBLIC_URL` in `apps/slack/.env`, run
   `bash apps/slack/scripts/create-app.sh --update`, and for `snowflake-oauth` show the user
   `ALTER SECURITY INTEGRATION AGENTS_SLACK_OAUTH SET OAUTH_REDIRECT_URI = 'https://<host>/link/callback'` to run
   (`create-oauth-integration.sh` never alters an existing integration).
5. Add the host's egress IP to `AGENTS_SLACK_INGRESS_POLICY` if `LOGIN_HISTORY` shows it blocked (show the SQL first).

## Verify

| Check | Expected |
|---|---|
| `curl -fsS http://127.0.0.1:8080/healthz` | `ok` |
| `CONN=<conn> bash apps/slack/scripts/smoke-test.sh https://<host>` | All `ok` (the URL wins over `EDGE_PUBLIC_URL`; `READY` needs `CONN` or `SERVICE`) |
| Event Subscriptions | Request URL **Verified** |
| DM the app | An answer streams |
| Restart the container | Linked users stay linked (volume persisted) |

Offline: `npx playwright test -c apps/slack/e2e/playwright.config.ts --project edge-local` runs this edge against a stub
upstream with dummy secrets.

## Known failure modes

| Symptom | Likely cause |
|---|---|
| `Missing required environment: …` | One of `SPCS_BASE`, `SPCS_PAT`, `EDGE_SESSION_SECRET`, `SLACK_SIGNING_SECRET`, `SLACK_SHARED_SECRET`, `SLACK_TEAM_ID` unset |
| `SLACK_AUTH_MODE must be snowflake-oauth, external-oauth, pat, keypair-service or local-pat` | Mode unset or misspelled |
| `SLACK_AUTH_MODE=<mode> needs BOT_LINK_SECRET` | Per-user mode without `BOT_LINK_SECRET` |
| `<KEY> must be at least 32 characters` | A secret under 32 characters |
| `SLACK_TEAM_ID must be a Slack team id (T…)` | Malformed team id |
| `PUBLIC_ORIGIN must be https…` | Set the public https origin, not `http://` |
| `TRUSTED_PROXY_HOPS must be an integer from 0 to 10` | Bad proxy hop count |
| Start fails opening the database, or links lost on restart | No writable persistent volume at `DATA_DIR` |
| Events URL not verified, 401 | Wrong `SLACK_SIGNING_SECRET`, or the proxy changes the body |
| Events silently unanswered | Another workspace: `SLACK_TEAM_ID` pin acks with an empty 200 |
| 403 `Forbidden origin` from the SPA | `ALLOWED_ORIGIN` is not the public origin |
| Edge 502 `Bad gateway` | `SPCS_BASE` wrong or the service is not `READY` |
| `Incoming request with IP/Token … is not allowed` | Policy lacks this host's egress IP (step 5) |
| Sign-in redirect mismatch | The Slack or Snowflake redirect still points at the Worker (step 4) |

More symptoms: [docs/slack/slack-troubleshooting.md](../../docs/slack/slack-troubleshooting.md).
