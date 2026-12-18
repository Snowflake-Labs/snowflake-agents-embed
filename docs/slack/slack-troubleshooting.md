# Slack troubleshooting

Fixes for the Slack host, by symptom. The install steps are in [slack-install.md](slack-install.md) and the request contract
is in [slack-architecture.md](slack-architecture.md). Every script reads only `apps/slack/.env`; run it with `bash`.

## How the edge gates requests

| Path | Gate at the edge | Then |
|---|---|---|
| `POST /api/slack/events`, `/interactivity`, `/commands` | `X-Slack-Signature` HMAC over `v0:<ts>:<body>` with `SLACK_SIGNING_SECRET`, 300 s skew; bad gets 401 `{"error":"Unauthorized"}`. `url_verification` is answered here | Forwarded to SPCS with `SPCS_PAT`; the server verifies the signature again (401 `Invalid signature`, or 404 when it has no signing secret) |
| `/link/start`, `/link/slack/callback`, `/link/callback` | A sealed link code (single use, 10 min) or `?app=1`, a signed state cookie, the Slack `id_token` | The link is sealed into KV (`link:<team>:<user>`) |
| `POST /session/redeem` | Allow-listed `Origin` (else 403), a one-time SPA sign-in code (single use, 60 s; a reuse gets 401) | Returns an edge session |
| `POST /session/refresh`, `/api/*` | Allow-listed `Origin` (`ALLOWED_ORIGIN`), capped body, `X-Edge-Session` | `/api/*` is proxied with the user token (per-user modes) or `X-Agents-Session` (service modes); `/api/token` is 404. A session signed in over 12 h ago gets 401 `reauth_required` |

## How to read this section

Each entry has an ID, then **Symptom**, **Cause**, **Fix** and **Verify**. `I` entries happen during install, `R` entries
after it. Service logs:

```bash
snow sql -c dev -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK',0,'agents-slack-app',400)"
```

Worker logs: `cd packages/slack-edge && npx wrangler tail <EDGE_WORKER_NAME>` (default `agents-embed-slack`).

## 1. During install

<a id="i1"></a>
### I1. Event Subscriptions request URL fails to verify

- **Symptom:** Slack shows "Your URL didn't respond with the value of the challenge parameter", or the edge returns 401.
- **Cause:** The edge is not deployed yet (`create-app.sh` ran before `deploy-edge.sh`), `EDGE_PUBLIC_URL` in the manifest
  differs from the real Worker URL, or the Worker's `SLACK_SIGNING_SECRET` does not match Basic Information, Signing Secret.
  The edge answers `url_verification` only after the signature check passes.
- **Fix:** Copy the signing secret again, run `set-edge-secrets.sh` and `deploy-edge.sh`, then `create-app.sh --update`.
  If the Worker URL changed, fix `EDGE_PUBLIC_URL` first; the manifest and the OAuth redirect use it.
- **Verify:** Event Subscriptions shows **Verified**; `smoke-test.sh` reports the unsigned webhook as refused.

<a id="i2"></a>
### I2. Invalid signature on every event

- **Symptom:** Worker logs show 401 for every Slack request, or the service log shows 401 `Invalid signature`.
- **Cause:** At the edge: the Worker secret is stale, or the request clock skew is over 300 s. At the server: the
  `SLACK_SIGNING_SECRET` Snowflake secret differs from the Worker secret (the edge passes, the server refuses). A server
  that answers 404 `Not found` has no signing secret at all.
- **Fix:** Put the same value in `.env`, then run `fill-dev-secrets.sh -c dev` and `deploy-spcs.sh -c dev` (the service
  reads secrets at start) and `set-edge-secrets.sh`.
- **Verify:** A DM to the app gets an answer; no 401 in either log.

<a id="i3"></a>
### I3. KV placeholder error on deploy

- **Symptom:** `deploy-edge.sh` dies with `SLACK_KV_NAMESPACE_ID is unset or a placeholder`, `validate-env.sh` flags
  `SLACK_KV_NAMESPACE_ID`, or a direct `wrangler deploy` complains about `REPLACE_WITH_KV_NAMESPACE_ID`.
- **Cause:** The KV namespace was never created, or `wrangler.jsonc` was deployed directly. It keeps its `REPLACE_*`
  placeholders by design; `deploy-edge.sh` renders a temp config with the real ids.
- **Fix:** `cd packages/slack-edge && npx wrangler kv namespace create BOT_LINKS`, put the id in `SLACK_KV_NAMESPACE_ID`, and
  deploy with `deploy-edge.sh`. Outside `public` mode it also needs `SPCS_VPC_SERVICE_ID`.
- **Verify:** `deploy-edge.sh` finishes; `validate-env.sh` is clean.

<a id="i4"></a>
### I4. `SLACK_TEAM_ID` missing or wrong

- **Symptom:** `validate-env.sh` or `set-edge-secrets.sh` refuses to run; the SPA shows the misconfigured page; or SPA sign-in
  fails with "You signed in to Slack as a different user or workspace than this link is for."
- **Cause:** The edge pins the SPA's Sign in with Slack to `SLACK_TEAM_ID`. It is required in every mode, and a value from
  another workspace (or an Enterprise Grid org id instead of the workspace id) refuses every sign-in.
- **Fix:** Run `auth.test` with the bot token and copy `team_id`; then `set-edge-secrets.sh` and `fill-dev-secrets.sh -c dev`.
- **Verify:** SPA sign-in ends in the chat view.

<a id="i5"></a>
### I5. Service not READY

- **Symptom:** `smoke-test.sh` (with `CONN` set) or `SHOW SERVICES` reports a status other than `READY`; the edge returns
  502 `Bad gateway` for webhooks.
- **Cause:** The image was not pushed, `create-dev-service.sql` still has a `REPLACE_WITH_*` placeholder, a `CONFIG` secret is
  missing, the compute pool is suspended, or the server failed to start (bad `SLACK_AUTH_MODE`, a dev auth mode in production).
- **Fix:** Read the service logs. Re-run `push-dev-image.sh -c dev` and the edited `create-dev-service.sql`, or
  `fill-dev-secrets.sh -c dev` then `deploy-spcs.sh -c dev`. `deploy-spcs.sh` only rolls an existing service.
- **Verify:** `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK')` shows `READY`.

<a id="i6"></a>
### I6. EAI or egress errors

- **Symptom:** Service logs show `[slack] auth.test failed`, fetch errors to `slack.com`, or Cortex calls fail with a network
  error.
- **Cause:** The service was created without `EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_SLACK_EAI)`, or `SLACK_EGRESS` and
  `SF_EGRESS` lost a host. Slack Web API calls go to `slack.com`; file uploads go to `files.slack.com`; slash-command and button replies go to
  `hooks.slack.com` (a missing host logs `[slack] background work failed: fetch failed`).
- **Fix:** Re-run `bootstrap-dev-spcs.sql` (idempotent) and confirm the service spec lists the EAI
  (`DESCRIBE SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK`).
- **Verify:** The service log has no `auth.test failed` after a restart.

<a id="i7"></a>
### I7. State store MERGE fails

- **Symptom:** Service logs show `Snowflake SQL API error: <status>` on the first turn or on `/snowflake channel-agent`;
  agent choices and threads are not remembered.
- **Cause:** The state store writes `STATE.SLACK_STATE` through the SQL API with the service's own SPCS token. That needs the
  service's `QUERY_WAREHOUSE` and `USAGE` on it for the service owner role (`SYSADMIN` in `create-dev-service.sql`), plus
  write access to the table. A missing grant or a warehouse placeholder left unreplaced fails the `MERGE`.
- **Fix:** `GRANT USAGE ON WAREHOUSE <SLACK_QUERY_WAREHOUSE> TO ROLE SYSADMIN;` and
  `ALTER SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK SET QUERY_WAREHOUSE = <SLACK_QUERY_WAREHOUSE>;` Check that
  `SLACK_STATE_TABLE` is `AGENTS_SLACK_APP_DB.STATE.SLACK_STATE`.
- **Verify:** `SELECT COUNT(*) FROM AGENTS_SLACK_APP_DB.STATE.SLACK_STATE` grows after a turn.

<a id="i8"></a>
### I8. Network policy blocks the service or the edge

- **Symptom:** The edge gets 401/403 from SPCS ingress, or OAuth sign-in to Snowflake is refused by a network policy.
- **Cause:** `AGENTS_SLACK_INGRESS_POLICY` lacks the Cloudflare ranges, the SPCS NAT /24 (it appears in `LOGIN_HISTORY` only
  after the service has run), or a self-hosted edge's egress IP. `create-oauth-integration.sh --apply` also fails if the
  policy does not exist yet.
- **Fix:** `set-svc-network-policy.sh -c dev --nat-cidr <cidr> --apply` (the dry run lists blocked IPs as candidates), then re-run
  `create-oauth-integration.sh -c dev --apply`.
- **Verify:** `DESCRIBE NETWORK POLICY AGENTS_SLACK_INGRESS_POLICY` lists every range.

## 2. After install

<a id="r1"></a>
### R1. Duplicate answers or Slack retries

- **Symptom:** The same question is answered twice, or Slack shows `X-Slack-Retry-Num` in the Worker log.
- **Cause:** Slack retries an event that was not acked within 3 s, for about an hour. The server acks before any network
  I/O and does the work afterwards. It dedupes in two steps: an in-memory check by `event_id` before the ack, then a durable
  claim (`event:<team>:<event_id>`, 1 h) in `SLACK_STATE_TABLE` before the work, so a retry that reaches another replica or
  a restarted pod is dropped. Duplicates happen when the state table is not set (`SLACK_SINGLE_REPLICA=1` or a dev auth
  mode keeps state in memory; a restart or a second replica answers a retry again), or when the durable claim fails (I7).
  A slow edge (cold SPCS, a slow token refresh) can still miss the 3 s window and cause the retry.
- **Fix:** Set `SLACK_STATE_TABLE` ([install § 9.2](slack-install.md#92-state-table)). If you run with
  `SLACK_SINGLE_REPLICA=1`, keep `MIN_INSTANCES = MAX_INSTANCES = 1`. Keep the compute pool running.
- **Verify:** One answer per question; the state table has one `event:` row per `event_id`.

<a id="r2"></a>
### R2. `link_required` or a sign-in loop

- **Symptom:** The app keeps sending a "Sign in" button, or the SPA gets 401 `link_required`.
- **Cause:** No link for this `team:user`; the link was deleted after a permanent refresh failure (refresh token expired or
  revoked, integration recreated); `/snowflake signout` ran; or the Snowflake OAuth integration does not issue refresh tokens
  ("The sign-in did not return a refresh token").
- **Fix:** Sign in again from the newest button. If it loops, check that `AGENTS_SLACK_OAUTH` has refresh tokens enabled and
  that `SNOWFLAKE_OAUTH_CLIENT_ID`/`_SECRET` on the Worker match it (`set-edge-secrets.sh`).
- **Verify:** The page ends with "Linked, return to Slack" and the next question is answered.

<a id="r3"></a>
### R3. Sign-in page errors

| Page text | Cause | Fix |
|---|---|---|
| "The Slack sign-in could not be verified." | `id_token` signature, `iss`, `aud` (`SLACK_CLIENT_ID`) or nonce check failed | Copy Client ID/Secret again; `set-edge-secrets.sh` |
| "You signed in to Slack as a different user or workspace than this link is for." | The `id_token` team or user differs from the link code's, or from `SLACK_TEAM_ID` for the SPA | Sign in to the right workspace in the browser; fix `SLACK_TEAM_ID` |
| "This sign-in link was already used." / "Link expired" | The Slack sign-in link is single use and lasts 10 minutes (600 s). The web SPA's `#code=` sign-in code lasts 60 s | Ask the app again for a fresh button, or open the SPA link again |
| "This sign-in attempt expired. Start again from Slack." | The state cookie expired or the browser dropped it | Start again; allow cookies for the edge host |
| "This edge is misconfigured (missing KEY)." | A Worker secret is unset | `set-edge-secrets.sh` |

<a id="r4"></a>
### R4. 503 with `Retry-After`

- **Symptom:** The edge returns 503 `{"error":"Temporarily unavailable"}` with `Retry-After: 5`.
- **Cause:** A temporary failure refreshing the user's Snowflake or Entra token (IdP or network). The link is kept.
- **Fix:** None needed if it clears; Slack retries events. If it persists, check the OAuth integration and network policy (I8).
- **Verify:** The next request succeeds.

<a id="r5"></a>
### R5. Answers do not stream

- **Symptom:** The answer appears in jumps every 1.5 s; the service log shows
  `[slack] startStream unavailable, falling back to chat.update:` or `[slack] appendStream failed`.
- **Cause:** `chat.startStream` is not available for this workspace, channel type or token. The fallback is by design.
- **Fix:** None required. Reinstall after `create-app.sh --update` if scopes are out of date.
- **Verify:** Answers still complete with buttons.

<a id="r6"></a>
### R6. Chart does not upload

- **Symptom:** The answer has no chart image; the service log shows `[chart] render failed:` or a `files.uploadV2` error.
- **Cause:** The `files:write` scope is missing (app not reinstalled after a manifest change), `files.slack.com` is not in
  `SLACK_EGRESS`, or the spec was refused by the chart sanitizer.
- **Fix:** `create-app.sh --update`, then reinstall; re-run `bootstrap-dev-spcs.sql` to restore the egress rule.
- **Verify:** The PNG appears in the thread under the answer.

A chart that has bars but no labels, tick values, legend text or title was rendered without fonts: the image lacks
`font-dejavu` (a custom image, or one built from an older `apps/slack/Dockerfile`). Rebuild and roll with
`deploy-spcs.sh -c dev`.

<a id="r7"></a>
### R7. Table is truncated

- **Symptom:** A table ends with "Showing N of M".
- **Cause:** Slack table blocks are capped; the server shows the first 20 rows and 20 columns.
- **Fix:** Click "Open full analysis" for the full result in the web SPA.
- **Verify:** The SPA shows every row.

<a id="r8"></a>
### R8. Assistant pane is missing

- **Symptom:** The app has no entry in the top-bar assistant pane.
- **Cause:** The installed app predates the `assistant_view` manifest section or the `assistant:write` scope, or the workspace
  does not allow AI apps.
- **Fix:** `create-app.sh --update`, then reinstall. In the app settings, check that the agent/assistant feature is on, and
  ask a workspace admin whether AI apps are allowed.
- **Verify:** The pane opens with the agent's sample questions as suggested prompts.

If a new assistant thread from an unlinked user says "Sign-in is not available right now. Try again in a minute." instead of
showing a **Sign in** button, the edge predates the fix that reads the user from `assistant_thread.user_id`. Run
`deploy-edge.sh` (or rebuild the Node edge image).

<a id="r9"></a>
### R9. Slash command times out

- **Symptom:** Slack shows "/snowflake failed with the error operation_timeout".
- **Cause:** The server acks every command before any network I/O (`help` and `signout` answer in the ack; the rest send their
  answer through `response_url`), so a timeout means the request reached the server late: the compute pool was resuming,
  the service was restarting, or the edge's user token refresh was slow.
- **Fix:** Retry after the service is `READY`. Keep the compute pool from auto-suspending if users need instant answers. If
  the command is acked but no answer follows, look for `[slack] background work failed:` or `[slack] command failed (ref …)`
  in the service log.
- **Verify:** `/snowflake help` replies at once.

"Sorry, /snowflake is not supported in threads." comes from Slack, not the app: Slack does not run slash commands in
threads, and when the app has the assistant view its DM **Chat** tab is a thread. Run the command in a channel or another
DM, or use the Home tab buttons (agent picker, sign out, write-back toggle). Questions in the Chat tab work as usual.

`/snowflake` subcommands are `help`, `agents`, `starters`, `channel-agent <db.schema.agent>|reset`, `writeback [kinds|all|off]`
and `signout` (`sign-out`, `logout`). Anything else is sent to the agent as a question. `channel-agent` from a non-admin
replies "Only workspace admins can set a channel’s default agent."

<a id="r10"></a>
### R10. Bot token revoked or app uninstalled

- **Symptom:** After `tokens_revoked` or `app_uninstalled`, the app stops answering, on every replica and after restarts.
- **Cause:** By design. The server writes a revocation record (`install:<team>`, with a fingerprint of the bot token) to
  `SLACK_STATE_TABLE` and skips all work while it matches the configured token. Without the state table the flag is in
  memory: other replicas, and the pod after a restart, try the old token and Slack returns `invalid_auth` or `token_revoked`.
- **Fix:** Reinstall the app, copy the new `SLACK_BOT_TOKEN`, run `fill-dev-secrets.sh -c dev` and `deploy-spcs.sh -c dev`.
  A new token no longer matches the fingerprint, so the record stops applying; you do not need to edit the table.
- **Verify:** The app answers again; `[slack] auth.test failed` is gone from the service log.

User sign-out is not affected: `/snowflake signout` makes the edge delete the KV link, which is durable.

<a id="r11"></a>
### R11. A turn fails with a reference

- **Symptom:** The app replies with an error and a reference; the service log has `[slack] turn failed (ref …)`.
- **Cause:** A Cortex error (agent not found or not allowed, missing grants for the user's role, warehouse) or
  `No service credential: no SPCS session token and SNOWFLAKE_PAT is unset` in a service mode.
- **Fix:** Search the log for the ref. Check `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST` and the user's grants on the agent.
- **Verify:** The same question is answered.

The user sees "Something went wrong talking to the agent (ref X). Try again, or continue in the app." for a turn, or
"Something went wrong (ref X). Try again." for a slash command. "Snowflake did not renew your sign-in just now. Try again in
a moment; you do not need to sign in again." is a transient token refresh failure (R4), not a lost link.

<a id="r12"></a>
### R12. Write-back is refused or fails

- **Symptom:** After an answer the app posts ":no_entry_sign: Not applied (kind): message", or `/snowflake writeback` refuses.
- **Cause:** Write-back runs only if the deployment ceiling (`SLACK_ALLOW_WRITEBACK`, `SLACK_WRITEBACK_KINDS`,
  `SLACK_WRITEBACK_CHANNELS`) and the conversation's `/snowflake writeback` setting both allow the kind
  ([install § 7](slack-install.md#7-write-back-and-admin-ceiling)). Each message:

| Message | Cause | Fix |
|---|---|---|
| "Write-back is turned off for this workspace." (from `/snowflake writeback`) | `SLACK_ALLOW_WRITEBACK` is not `1` on the service | Set it in the service spec, then `deploy-spcs.sh` |
| "Only workspace admins can turn on write-back in a channel." | The caller is not a workspace admin or owner, or not in `SLACK_CHANNEL_ADMINS` | Ask an admin; anyone can set their own DMs |
| "Run `/snowflake writeback` in a conversation." | The command had no channel | Run it in the channel or DM |
| "Unknown action `x`. Use postMessage, scheduleMessage, createCanvas, openUrl, all or off." | A typo in the kind list | Use the listed names |
| "Write-back is not turned on for this conversation." | The conversation's setting is off or lacks the kind, or the ceiling removed it | `/snowflake writeback <kinds>` here; check `SLACK_WRITEBACK_KINDS` |
| "Already applied." | The same action from the same answer already ran (claimed for 24 h); `openUrl` is never claimed | None; ask again for a new answer |
| "<#C> is not on the write-back channel list." | The target channel is not in `SLACK_WRITEBACK_CHANNELS` | Add it, then `deploy-spcs.sh` |
| "I am not a member of that channel." | `not_in_channel` | `/invite @<app>` in the target channel |
| "I cannot see that channel." | `channel_not_found` (private, deleted or wrong id) | Invite the app or fix the channel |
| "The Slack app is missing the scope for this action; ask your admin to reinstall it." | `missing_scope`, usually `canvases:write` | `create-app.sh --update`, then reinstall the app |
| "postAt must be at least a minute in the future." / "postAt must be within 120 days." | `scheduleMessage` time is under 60 s ahead or over 120 days out | Ask for a time in range |
| "url must be an https URL." | `openUrl` target is not https | None; the action is refused by design |
| "Slack rejected the action." | Any other Slack error | Read `[slack] write-back <kind> failed:` in the service log |

  Text over 3000 characters, a title over 120 or canvas content over 50000 is refused before Slack is called.
  `canvases:write` is in the manifest only when the ceiling allows `createCanvas`, so adding `createCanvas` later needs
  `create-app.sh --update` and a reinstall.
- **Fix:** As in the table.
- **Verify:** The app posts ":white_check_mark: Posted the message here." (or "Scheduled the message for …", "Created the
  canvas *title*.").

![Write-back refused](images/slack-error-writeback-denied.png)

<a id="r13"></a>
### R13. Rate limits

- **Symptom:** The SPA shows "You're sending messages too quickly. Please wait a moment and try again."; or a burst of
  Slack events gets no answer and the service log shows `[slack] webhook rate limit hit; event dropped`.
- **Cause:** The limits, all per 60 s:

| Where | Limit | Over the limit |
|---|---|---|
| Edge, Slack webhooks | 600 per team | Empty 200 (so Slack does not retry); the event is dropped |
| Edge, SPA `/api/*` | 120 per `team:user` | 429 `{"error":"Too many requests"}` with `Retry-After: 60` |
| Server, Slack webhooks | 600 per team, after the signature check | Empty 200, `[slack] webhook rate limit hit; event dropped` |
| Server, cortex routes | 600 per IP, 60 per user token | 429 |

  The Worker uses the `RATE_LIMIT_WEBHOOK` and `RATE_LIMIT_API` bindings, which count per Cloudflare location and are
  approximate; the Node edge counts in memory per process. Slack's own 429s on Web API calls are retried twice, waiting
  `Retry-After` (capped at 30 s); after that the call fails and is logged.
- **Fix:** Wait. For a real load (a busy channel), ask whether the app should answer there. The limits are code constants;
  changing them needs a code change.
- **Verify:** The next message after a minute is answered.

<a id="r14"></a>
### R14. Service refuses to start: `SLACK_STATE_TABLE is required`

- **Symptom:** The service is not READY and its log shows "SLACK_STATE_TABLE is required when NODE_ENV=production (dedupe
  and revocation must survive restarts); set SLACK_SINGLE_REPLICA=1 to accept in-memory state."
- **Cause:** The service spec has no `SLACK_STATE_TABLE`.
- **Fix:** Add `SLACK_STATE_TABLE: AGENTS_SLACK_APP_DB.STATE.SLACK_STATE` to the service spec and recreate or roll it
  ([install § 9.2](slack-install.md#92-state-table)). Set `SLACK_SINGLE_REPLICA=1` only for a single-instance service that
  accepts duplicate answers and forgotten revocations after a restart.
- **Verify:** The service is READY; R1 and R10 behave as described.

<a id="r15"></a>
### R15. The web SPA shows an error screen

| SPA text | Cause | Fix |
|---|---|---|
| "You do not have access to that resource." | The agent or its objects are not granted to the caller's role (`agent_forbidden`) | Grant `USAGE` on the agent and its tools to the role; check `AGENT_ALLOW_LIST` |
| "Your Snowflake account's network policy is blocking this connection. Contact your Snowflake administrator." | The user's (per-user modes) or the service user's network policy refuses the call | I8; for per-user modes, the user's admin must allow the SPCS path |
| "You're sending messages too quickly. Please wait a moment and try again." | Rate limit | R13 |
| Sign-in prompt, or 401 `reauth_required` | No link, or the session was signed in over 12 h ago | Sign in again (R2) |

![Agent forbidden](images/slack-error-agent-forbidden.png)

![Network policy](images/slack-error-network-policy.png)

In Slack, a command from a user without a link answers with the sign-in prompt:

![Not linked](images/slack-error-not-linked.png)

<a id="r17"></a>
### R17. The bot answers "Sorry, this Snowflake agent is available only to full members of this workspace."

- **Symptom:** A user gets this private reply in Slack, or the web SPA gets 403 `not_a_member`.
- **Cause:** The server refused a guest (`is_restricted` / `is_ultra_restricted`), a Slack Connect user from another
  organization (`user_team` or `users.info` `team_id` differs from `SLACK_TEAM_ID`, or `is_stranger`), or `users.info`
  failed (the check fails closed). The log shows `refused a guest or external user team=… user=…`.
- **Fix:** Expected for guests and external users. To admit them, set `SLACK_ALLOW_GUESTS=1` or `SLACK_ALLOW_EXTERNAL_USERS=1`
  in the service spec and roll the service; in a service mode they then use the shared identity. For a full member, check the
  bot token has `users:read` and `SLACK_TEAM_ID` is the workspace's `T…` id (Enterprise Grid org-wide installs are not supported).
- **Verify:** The user's next mention is answered. Results are cached for 10 minutes per user.

<a id="r16"></a>
### R16. State reads and claims fail: `invalid identifier 'EXPIRES_AT'`

- **Symptom:** The service is READY but the log shows `Snowflake SQL API error` on state reads, answers repeat or never
  arrive, and `deploy-spcs.sh` stops with "has no EXPIRES_AT".
- **Cause:** `STATE.SLACK_STATE` was created by an older `bootstrap-dev-spcs.sql` without the `EXPIRES_AT` column that claims
  and reads use. Rolling the service onto a new image does not change the table.
- **Fix:** `bash apps/slack/scripts/deploy-spcs.sh --migrate-state`, or run
  `ALTER TABLE AGENTS_SLACK_APP_DB.STATE.SLACK_STATE ADD COLUMN IF NOT EXISTS EXPIRES_AT TIMESTAMP_NTZ`. Existing rows keep
  `EXPIRES_AT` NULL, so they stay durable.
- **Verify:** `SHOW COLUMNS LIKE 'EXPIRES_AT' IN TABLE AGENTS_SLACK_APP_DB.STATE.SLACK_STATE` returns one row.

## 3. Diagnostics

```bash
bash apps/slack/scripts/validate-env.sh            # read-only .env check; --live adds edge /healthz only
CONN=dev bash apps/slack/scripts/smoke-test.sh     # edge, webhook gate, /api gate; READY only with CONN or SERVICE
bash apps/slack/scripts/teardown.sh plan -c dev    # read-only list of every object
bash apps/slack/scripts/tests/dry-run.sh           # offline script checks
```
