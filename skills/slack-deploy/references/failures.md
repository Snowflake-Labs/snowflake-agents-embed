# Slack failure catalog

Customer-safe probes. Do not print secret values. After any `set-edge-secrets.sh`, run `deploy-edge.sh` so the Worker picks
up the new secrets, then `smoke-test.sh`. Full entries (I1 to I10, R1 to R17):
[slack-troubleshooting.md](../../../docs/slack/slack-troubleshooting.md).

## Events URL and webhooks

| Symptom | Cause / fix |
|---|---|
| Event Subscriptions request URL does not show **Verified** | The edge answers `url_verification` itself, so the challenge fails only when the edge is not deployed, not reachable over public HTTPS, or the signature check fails. Run `smoke-test.sh`; check `EDGE_PUBLIC_URL`; then `create-app.sh --update` (I1). |
| Every event gets 401 (`Invalid signature` from the server) | Wrong or stale `SLACK_SIGNING_SECRET` on the Worker or Node edge, a request older than five minutes (clock skew), or a proxy that rewrites the body. Re-copy the signing secret from Basic Information, `set-edge-secrets.sh`, `deploy-edge.sh` (I2). |
| Events from a workspace get no answer and nothing in the service log | The edge pins `SLACK_TEAM_ID`: another team is acked with an empty 200 and never forwarded. Set `SLACK_TEAM_ID` to the `team_id` from `auth.test` on both the edge and the service (I4). |
| Some events dropped under load, `[slack] webhook rate limit hit; event dropped` | Per-team webhook limit (600 a minute at the edge and in the server). Over the limit the request is acked with a 200 so Slack does not retry. Expected during floods; look for a loop (a bot answering itself) before raising it. |
| Duplicate answers | Slack retried a slow ack, or the state store is not shared between replicas (R1). |
| "Sorry, /snowflake is not supported in threads." | Slack's own refusal: slash commands do not run in threads, and with the assistant view the app's DM Chat tab is a thread. Run it in a channel or another DM, or use the Home tab (R9). Not an app fault. |

## Boot refusals

| Symptom | Cause / fix |
|---|---|
| Node edge: `Missing required environment: …` | One of `SPCS_BASE`, `SPCS_PAT`, `EDGE_SESSION_SECRET`, `SLACK_SIGNING_SECRET`, `SLACK_SHARED_SECRET`, `SLACK_TEAM_ID` is unset. The message names the key. |
| Node edge: `<KEY> must be at least 32 characters` | `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET` or `SLACK_SHARED_SECRET` is too short. Regenerate (`set-edge-secrets.sh` generates absent ones). |
| Node edge: `SLACK_AUTH_MODE must be snowflake-oauth, external-oauth, pat, keypair-service or local-pat` | Mode unset or misspelled. |
| Node edge: `SLACK_AUTH_MODE=<mode> needs BOT_LINK_SECRET` | A per-user mode without `BOT_LINK_SECRET`. |
| Node edge: `SLACK_TEAM_ID must be a Slack team id (T…)` | A malformed team id. |
| Worker: `Proxy misconfigured: missing <KEY>` (500), sign-in page `This edge is misconfigured (missing <KEY>).` | A Worker secret or binding (`BOT_LINKS`) is unset. `set-edge-secrets.sh`, then `deploy-edge.sh`. |
| Service: `SLACK_TEAM_ID is required when NODE_ENV=production (events from other workspaces are dropped).` | Set `SLACK_TEAM_ID` in the service spec and secrets. |
| Service: `SLACK_STATE_TABLE is required when NODE_ENV=production (dedupe and revocation must survive restarts); set SLACK_SINGLE_REPLICA=1 to accept in-memory state.` | `create-dev-service.sql` sets `SLACK_STATE_TABLE: AGENTS_SLACK_APP_DB.STATE.SLACK_STATE`; restore it. `SLACK_SINGLE_REPLICA=1` only for one replica that may lose state on restart. |
| Service: `SLACK_STATE_TABLE must be an unquoted identifier: …` | Use `[DB.][SCHEMA.]TABLE` with letters, digits, `_` and `$`. |
| Service: state MERGE fails in the log | The table is missing or the role lacks grants; re-run `bootstrap-dev-spcs.sql` (I7). |
| `deploy-spcs.sh`: `has no EXPIRES_AT`, or `invalid identifier 'EXPIRES_AT'` in the log | The state table predates the claim column. `deploy-spcs.sh --migrate-state` adds it (R16). |
| Service: `Invalid SLACK_AUTH_MODE "<mode>" …`, `SLACK_AUTH_MODE "keypair-service" requires SLACK_ALLOW_KEYPAIR=1 (admin opt-in).` | Fix the mode or add the opt-in. `local-pat` is refused in production. |
| Service: `EDGE_PUBLIC_URL is required for SLACK_AUTH_MODE "<mode>" …` / `EDGE_PUBLIC_URL must be a bare https origin (no path).` | Per-user modes build the sign-in link on the edge origin. |
| Service: `SLACK_BOT_TOKEN must be a bot token (xoxb-…).` | The wrong token was copied. |

## Sign-in and sessions

| Symptom | Cause / fix |
|---|---|
| Sign-in button loops, `link_required` (401) | The user has no account link, or links were lost (KV namespace replaced, Node edge without a persistent `DATA_DIR`). Sign in again from Slack (R2). |
| `/session/refresh` 401 `{"error":"reauth_required"}`; the SPA asks to sign in again | The web session is capped at 12 h from sign-in. Expected; sign in again from Slack. |
| "This sign-in link was already used." / "Link expired" | Sign-in link codes are single use and last 600 s (10 min). Ask the app for a new link (R3). |
| SPA `#code=` fails with 401 on `/session/redeem` | The one-time code was already redeemed (reload of the same URL) or is older than 60 s. Open the app again from Slack. 403 means the request `Origin` is not `ALLOWED_ORIGIN`. |
| "You signed in to Slack as a different user or workspace than this link is for." | The browser's Slack session is another user or workspace, or `SLACK_TEAM_ID` is wrong (I4, R3). |
| 403 `Forbidden origin` from the SPA | `ALLOWED_ORIGIN` is not the origin serving the SPA. |
| Ephemeral "Snowflake did not renew your sign-in just now. Try again in a moment; you do not need to sign in again." | The IdP token refresh failed transiently; the edge sent `X-Link-Transient: 1` (the SPA gets a 503 `Retry-After: 5`). Retry; if it persists check the OAuth integration and egress (R4). |

## Agent access

| Symptom | Cause / fix |
|---|---|
| Bot: `You don't have access to the agent <FQN>. Choose another with /snowflake agents.`; SPA: `You do not have access to that resource.` | Cortex returned 403 or 404 for the user's role (`agent_forbidden`). Grant `USAGE` on the agent and its tools to the user's default role, or pick another agent. |
| `That agent is not allowed: …` | The agent FQN failed validation or is outside the allowlist. |
| SPA: `Your Snowflake account's network policy is blocking this connection. Contact your Snowflake administrator.`; bot: `Something went wrong talking to the agent (ref …)` with `390422` in the log | A network policy blocks the caller. For the service user, re-run `set-svc-network-policy.sh` (with `--nat-cidr` once the SPCS NAT /24 is known) and `--apply`. Never edit the account policy or a person's policy; show the SQL to an admin (I8). |
| `Snowflake SQL API error` in the log | Warehouse grant on `SLACK_QUERY_WAREHOUSE` (I7). |

## Write-back

| Symptom | Cause / fix |
|---|---|
| `/snowflake writeback …` replies `Write-back is turned off for this workspace.` | The admin ceiling is off: `SLACK_ALLOW_WRITEBACK` unset. Set it (and `SLACK_WRITEBACK_KINDS`), roll the service. |
| `Write-back is off in this channel.` / `Write-back is off in your DMs.` | No kinds are on in that conversation (or none survive the ceiling). Run `/snowflake writeback <actions\|all>` there; channels need a workspace admin (`Only workspace admins can turn on write-back in a channel.`). |
| `:no_entry_sign: Not applied (<kind>): Write-back is not turned on for this conversation.` | The agent emitted a `slack-action` block but the conversation has no kinds on. |
| `:no_entry_sign: Not applied (<kind>): Already applied.` | Each action runs once per answer; a retry or edit does not re-run it. Expected. |
| `Not applied (createCanvas): The Slack app is missing the scope for this action; ask your admin to reinstall it.` | `canvases:write` is missing. `create-app.sh` adds it only when the ceiling includes `createCanvas`; set the ceiling, `create-app.sh --update`, reinstall the app. |
| `Not applied (…): I am not a member of that channel.` / `I cannot see that channel.` | Invite the app to the channel. |

## Edge and service

| Symptom | Cause / fix |
|---|---|
| `SLACK_KV_NAMESPACE_ID is unset; re-run with --create to find or create the SLACK_BOT_LINKS KV namespace` | `deploy-edge.sh --create` finds or creates it and saves the id (I3). |
| `SLACK_KV_NAMESPACE_ID is a placeholder; clear it and re-run with --create …` | Clear the value, then `deploy-edge.sh --create` (I3). |
| `SLACK_KV_NAMESPACE_ID is not a KV namespace on this Cloudflare account` | Wrong Cloudflare login or a foreign id; `npx wrangler whoami`, then clear it and `--create` (I3). |
| `tooling.tokens.rotate failed; using SLACK_CONFIG_TOKEN as it is` | The refresh token was used or revoked; generate a new pair (I9). |
| `SNOWFLAKE_OAUTH_SCOPE must include session:role:<ROLE>` | Unset it or use `session:role:AGENTS_SLACK_USER`, then `set-edge-secrets.sh` (I10). |
| `… does not exist. First deploy: deploy-spcs.sh --create` / `… already exists. Drop --create` | First install vs roll (install 3.7). |
| `SPCS_BASE in … is not this service's ingress; left it` | The service was re-created; `deploy-spcs.sh --update-env`, then `set-edge-secrets.sh`. |
| Edge 503 `Retry-After: 5` | Temporary token refresh failure (R4). |
| Edge 429 `Too many requests` on `/api/*` | Per-user API limit at the edge; wait 60 s. |
| Edge 502 `Bad gateway` | `SPCS_BASE` wrong or the service is not `READY` (I5). |
| Service not `READY` | `SYSTEM$GET_SERVICE_LOGS`; often a boot refusal above (I5). |
| No chart, no stream, no assistant pane, slash timeout | R5 to R9. |
| Bot silent after an uninstall or token rotation | R10: reinstall, copy the new `SLACK_BOT_TOKEN`, `fill-dev-secrets.sh`, roll the service. |
