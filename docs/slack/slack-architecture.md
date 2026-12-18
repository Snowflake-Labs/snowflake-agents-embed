# Slack host architecture

The Slack host has the same features as Teams: a bot (DMs, @mentions, the assistant pane, App Home,
the `/snowflake` command, a message shortcut and link unfurls) and a web chat SPA served by the edge.
This page is the contract between `packages/slack-edge`, `packages/slack-server` and `packages/slack`.

## Topology

```
Slack ──HTTPS: Events API, interactivity, slash command──▶ slack-edge (Worker or Node)
    ├─ verifies X-Slack-Signature (HMAC-SHA256 over v0:<ts>:<raw body>, 300 s skew)
    ├─ answers url_verification itself
    ├─ looks up the account link for team:user and refreshes the Snowflake token
    └─ forwards the raw body to SPCS with SPCS_PAT ──▶ slack-server (SPCS)
                         ├─ verifies the signature again (SLACK_SIGNING_SECRET secret)
                         ├─ acks within 3 s, then works in the background
                         └─ Cortex run; Slack Web API calls with the bot token (EAI to slack.com)

Browser ──Sign in with Slack (OIDC)──▶ slack-edge serves the packages/slack SPA
    └─ X-Edge-Session JWE ─▶ link lookup ─▶ /api/* proxy (shared Cortex routes)
```

In local dev, `SLACK_TRANSPORT=socket` makes the server open a Socket Mode connection with
`SLACK_APP_TOKEN` and skip the edge. The server refuses Socket Mode when `NODE_ENV=production`.

## Server auth modes (`SLACK_AUTH_MODE`)

| Mode | Snowflake credential for a turn |
|---|---|
| `snowflake-oauth` (default) | The user's token from the link store. The link is made with a Snowflake `OAUTH_CLIENT = CUSTOM` integration (PKCE, refresh token) |
| `external-oauth` | The user's IdP (Entra) access token from the link store. External OAuth maps `upn` to `LOGIN_NAME` |
| `keypair-service` | A key-pair JWT for the service user. Needs `SLACK_ALLOW_KEYPAIR=1` |
| `pat` | The service PAT |
| `local-pat` | `SNOWFLAKE_PAT`. Dev only: refused in production or on a non-loopback bind |

In the two per-user modes, a user with no link gets a sign-in button. In the three service modes,
every Slack user shares one Snowflake identity, and the SPA sets `perUserHistory: false`.

## Who may use the bot

Only full members of `SLACK_TEAM_ID`, in every auth mode. The server (`bot/membership.ts`) checks the
acting user before any handler work runs (after the 3 s ack) and before the SPA gets a credential:

- **Slack Connect users** from another organization are refused: the payload's `user_team`
  (`event.user_team`, `payload.user.team_id`, the command's `user_team`) differs from the workspace,
  or `users.info` reports another `team_id` (or `is_stranger`). `SLACK_ALLOW_EXTERNAL_USERS=1` lets them in.
- **Guests** (`users.info` `is_restricted` or `is_ultra_restricted`) are refused unless
  `SLACK_ALLOW_GUESTS=1`.
- A failed `users.info` lookup refuses too (fail closed); answers are cached for 10 minutes per user.

The refusal is private and polite: an ephemeral message for a mention or DM, the `response_url` for a
command or interaction, and a one-line Home tab. The SPA's `/api/*` gets 403 `not_a_member`: the edge
sends `X-Slack-Team` and `X-Slack-User` from the sealed session (a client copy is dropped), and the
server checks them with the same rules. In the service modes this is the only gate between a guest and
the shared identity.

## Edge to server contract (webhooks)

Paths: `POST /api/slack/events`, `/api/slack/interactivity`, `/api/slack/commands`.

- The body is forwarded byte for byte. The content type is `application/json` for events and
  `application/x-www-form-urlencoded` for commands and interactivity (`payload=` holds the JSON).
- The edge forwards these Slack headers: `X-Slack-Signature`, `X-Slack-Request-Timestamp`,
  `X-Slack-Retry-Num` and `X-Slack-Retry-Reason`.
- The acting identity is `team_id` plus the user id: `event.user` for events, `payload.user.id` for
  interactivity, `user_id` for commands. Events from bots (`event.bot_id` set) skip the link lookup.
- Before any link lookup, the edge drops (empty 200, so Slack does not retry) a request whose
  `team_id` is not `SLACK_TEAM_ID`, or a team over 600 webhooks a minute.
- The edge always sends `X-Agents-Session` (`SLACK_SHARED_SECRET`). The server compares it in
  constant time before it trusts any of the identity headers below.
- In per-user modes the edge adds exactly one of:
  - `X-User-Access-Token`: a valid Snowflake token for that user (at least 120 s left)
  - `X-Link-Code`: a sealed link code for team:user (single use, 10 minutes)
  - `X-Link-Transient: 1`: the IdP refresh failed for a temporary reason. The edge never sends
    Slack a 503; the server posts the user an ephemeral "try again in a moment".
- A response header `X-Unlink: 1` from the server makes the edge delete the link. The edge does not
  pass this header on to Slack.
- The edge strips any `X-User-Access-Token`, `X-Link-Code`, `X-Agents-Session` or `X-Bot-Auth` that
  the client sent, then sets the trusted values itself.

The server acks before any network I/O, well inside Slack's 3 s. Before the ack it only filters the
workspace, checks an in-memory `event_id` set and decides on sign-out, so `X-Unlink` can go on the
ack. Everything else runs after the ack: the durable claim on `event:<team>:<event_id>`, the
installation check, the identity and the handler. Slash commands and interactions that need a
reply post it through `response_url`.

- Dedupe is durable only with the state table (`SLACK_STATE_TABLE`): the claim is a `MERGE` on the
  key with an `EXPIRES_AT`, so one replica wins across pods and restarts. Without the table it is
  per process, and a restart can run a retried event twice.
- A revocation (`tokens_revoked`, `app_uninstalled`) is recorded in the state table against the bot
  token's fingerprint, so every replica stops using that token. Installing a new `SLACK_BOT_TOKEN`
  clears it.
- The server also limits each team to 600 webhooks a minute (in process) and drops the excess with
  an empty 200.
- A pod that crashes after the ack loses that turn; Slack does not retry a 200.

## Account link

The code for this is the host-neutral `edge-core/account-link` module: `KvLike`, sealing, link codes,
`consumeJti` and the SQLite KV. Slack supplies its own issuer and salt (`agents-embed-slack-link`) and
the token-refresh function.

- KV key: `link:<team_id>:<user_id>`. The record is sealed with HKDF from `BOT_LINK_SECRET` and kept
  90 days, but the Snowflake refresh token inside it lasts 30 (`OAUTH_REFRESH_TOKEN_VALIDITY`), after which the
  refresh fails permanently and the user links again. A cached access token is reused until 120 s before it expires, then refreshed. A temporary
  refresh failure returns 503 with `Retry-After: 5`. A permanent one deletes the link.
- The sign-in URL is `${EDGE_PUBLIC_URL}/link/start?code=<code>`. It is sent only to that user, as an
  ephemeral message or a DM.
- `GET /link/start` checks the code without using it up, sets a signed state cookie, and redirects to
  Sign in with Slack (`https://slack.com/openid/connect/authorize`, `scope=openid`, nonce, `team`).
- `GET /link/slack/callback` exchanges the code (`openid.connect.token`) and verifies the `id_token`:
  JWKS from `https://slack.com/openid/connect/keys`, `iss=https://slack.com`, `aud=SLACK_CLIENT_ID`,
  and the nonce. **It requires `https://slack.com/team_id` and `https://slack.com/user_id` to equal
  the code's team and user.** This stops someone who obtained another user's link code from
  attaching their own Snowflake login to that user's Slack account. It then redirects to the
  Snowflake (or Entra) authorize endpoint with PKCE.
- `GET /link/callback` exchanges the code, requires a refresh token, uses up the code's `jti`, seals
  the link, and shows a page saying "Linked, return to Slack".
- Using up a `jti` is atomic on the Node edge (SQLite `INSERT … ON CONFLICT`, `putIfAbsent`). Workers
  KV has no compare-and-set, so there it is a read then a write and two racing callbacks could both
  pass. The code is still bound to one team:user and lives 10 minutes, and the Slack `id_token` must
  name that same user.

The SPA uses the same flow without a code: `/link/start?app=1`. The identity comes from the OIDC
`id_token`. The flow ends by redirecting to `/#code=<one-time code>`. If the user is already linked, it
skips the Snowflake step. In service modes, the Slack OIDC step still runs, so the SPA is open only
to people who can sign in to the workspace; the server then refuses guests and external users
(see [Who may use the bot](#who-may-use-the-bot)).

## Edge session (SPA)

`createEdgeSessionCodec` uses issuer and salt `agents-embed-slack-edge` and info `edge-session/v1`.
Claims are `{ t: team_id, u: user_id, n?: display name, a: first-sign-in epoch seconds }`. A session
lives at most an hour (`edgeSessionTtlS`).

- The sign-in flow ends at `/#code=<code>`, never at a session. The code is sealed with the same
  secret (issuer `agents-embed-slack-spa-code`, info `spa-code/v1`), lives 60 s and is single use.
  The SPA strips the fragment at once and trades the code at `POST /session/redeem` (body
  `{ code }`, allow-listed `Origin`) for `{ session, expiresIn, userName? }`. The code is spent in
  `BOT_LINKS` when bound, else in the isolate's memory, so a URL leaked through history or a
  screenshot cannot be replayed.
- `/api/*` is limited to 120 requests a minute per team:user; the excess gets 429 with
  `Retry-After: 60`.
- `POST /session/refresh` (header `X-Edge-Session`, body `{}`) returns
  `{ session, expiresIn, userName? }` for a still-valid session. It keeps `a` and refuses with 401
  once `a` is more than 12 hours old, so a held session cannot be renewed forever without a new
  Slack sign-in. In per-user modes it also returns 401 `link_required` when the link is gone. The
  route requires an allow-listed `Origin` and a capped body, like every mint route.
- The SPA parks `?thread=&agent=` in sessionStorage before the sign-in round trip. The edge takes
  no return URL, so it has no open redirect. For each `/api/*` request, the edge opens the session, looks
up the link, and attaches the user token. With no link it returns 401 `{ "error": "link_required" }`.
The edge alone sets `X-Agents-Session` to `SLACK_SHARED_SECRET` in every mode (a client value is
always dropped), plus `X-Slack-Team` and `X-Slack-User` from the session for the membership check. In
service modes the server's resolver then uses the service credential.

Edge configuration notes:

- The SPA flow has no link code, so the edge pins the workspace with `SLACK_TEAM_ID` and refuses an
  `id_token` from any other team.
- The OIDC state cookie is sealed with `EDGE_SESSION_SECRET`.
- Snowflake OAuth uses `SNOWFLAKE_ACCOUNT_URL` and `SNOWFLAKE_OAUTH_CLIENT_ID`/`_SECRET`/`_SCOPE`.
  Entra uses `EXTERNAL_OAUTH_TENANT_ID`/`_CLIENT_ID`/`_CLIENT_SECRET`/`_SCOPE`.
- With `scope=openid` alone, the `id_token` usually has no display name, so `n` is often absent.
- The limits use the Workers rate-limit bindings `RATE_LIMIT_WEBHOOK` (600 a minute, keyed by team)
  and `RATE_LIMIT_API` (120 a minute, keyed by team:user) from `wrangler.jsonc`. They count per
  colo and are approximate. Without a binding (the Node edge, or a Worker deployed without one) the
  edge counts in process memory, which is exact for one Node replica.

## Agent selection

- In a channel: the channel default, then `DEFAULT_AGENT_FQN`.
- In a DM or the assistant pane: the user's own choice, then `DEFAULT_AGENT_FQN`.
- `/snowflake channel-agent <fqn>` is allowed for workspace admins and owners (`users.info`) and for
  user ids listed in `SLACK_CHANNEL_ADMINS`.
- The static `AGENT_ALLOW_LIST` and dynamic discovery work as they do in Teams.

## State

`StateStore` is a typed layer over a key-value store. With `SLACK_STATE_TABLE` set it is a Snowflake
table, written through the SQL API with the service's own SPCS token (`/snowflake/session/token`);
otherwise (dev auth modes, or `SLACK_SINGLE_REPLICA=1`) it is in process memory. With
`NODE_ENV=production` the server refuses to start without one of the two
([R14](slack-troubleshooting.md#r14)).

| Key | Value | Notes |
|---|---|---|
| `agent:user:<team>:<user>` | Agent FQN | The user's choice; cached briefly in process |
| `agent:channel:<team>:<channel>` | Agent FQN | Channel default; cached briefly |
| `thread:<team>:<channel>:<thread_ts>` | `{ threadId, parentMessageId }` | Slack thread to Cortex thread |
| `writeback:<team>:channel:<id>` or `writeback:<team>:user:<id>` | `*` or a kind CSV | The conversation's `/snowflake writeback` setting; a DM is keyed by user |
| `claim:event:<team>:<event_id>` | Expiry | Event dedupe, 1 h |
| `claim:wb:<team>:<channel>:<answer>:<n>` | Expiry | Write-back once per action, 24 h |
| `install:<team>` | `{ revokedAt, token }` | Revocation record; `token` is the bot token's fingerprint |

A claim is a `MERGE` with an `EXPIRES_AT`, true for exactly one caller until it expires, so it holds
across replicas and restarts.

Installations go through `InstallationStore`, for a single workspace from env and secrets
(`SLACK_BOT_TOKEN`, `SLACK_TEAM_ID`). `get(teamId)` returns `{ botToken, botUserId }` without network
I/O, so it can run before the ack. `DurableInstallationStore` adds `active(teamId)`, checked after the
ack, which is false while `install:<team>` names the current token's fingerprint. A new
`SLACK_BOT_TOKEN` does not match, so a reinstall clears the revocation without a table edit.

## Write-back

The agent can act in Slack by emitting a fenced `slack-action` JSON block. The server strips the
block from the answer (streaming never shows a partly written fence), checks it, runs it once and
posts a result line under the answer: ":white_check_mark: message" or ":no_entry_sign: Not applied
(kind): message".

- Kinds: `postMessage`, `scheduleMessage` (60 s to 120 days ahead), `createCanvas` (shared with the
  asker only) and `openUrl` (an https button).
- Allowed kinds are the admin ceiling (`SLACK_ALLOW_WRITEBACK=1`, `SLACK_WRITEBACK_KINDS`, empty for
  all) intersected with the conversation's setting. The default is none. A channel's setting needs a
  workspace admin or owner, or a user in `SLACK_CHANNEL_ADMINS`; anyone sets their own DMs.
- A target channel other than the current one must be in `SLACK_WRITEBACK_CHANNELS`.
- The agent sees a short preamble listing the allowed kinds only when at least one is allowed.
- Each action except `openUrl` is claimed (`claim:wb:…`, 24 h), so a retried or replayed answer does
  not post twice.
- Limits: text 3000 characters, title 120, canvas 50000. Slack errors map to fixed copy
  ([R12](slack-troubleshooting.md#r12)).

## Rendering

- Streaming: `chat.startStream`, `chat.appendStream`, `chat.stopStream`. If those fail, the server
  falls back to `chat.update`, at most once every 1.5 s.
- Answer text goes in a `markdown` block. Citations go in a context block.
- Tables use a Block Kit `table` block: the first 20 rows, then "Showing N of M".
- Charts: `sanitizeChartSpec` plus a deny-all loader, then Vega to SVG, then a PNG made with
  `@resvg/resvg-js`, uploaded into the thread with `files.uploadV2`.
- Buttons: 👍/👎 (`submitFeedback`), Cortex follow-up suggestions, and "Open full analysis", which
  links to `${EDGE_PUBLIC_URL}/?thread=<id>&agent=<fqn>`.
- Assistant pane: `assistant.threads.setSuggestedPrompts` (the agent's sample questions),
  `setStatus` while working, and `setTitle`.

## Slack app manifest

- Bot scopes: `app_mentions:read`, `assistant:write`, `chat:write`, `commands`, `files:write`,
  `im:history`, `links:read`, `links:write`, `users:read`. The bot reads no channel history: a
  mention, DM or shortcut payload carries the message text, and `chat.postMessage` to a user ID opens
  the app DM without `im:write`.
- `canvases:write` is added by `create-app.sh` only when the write-back ceiling allows
  `createCanvas`. Scope changes reach the installed app only after `create-app.sh --update` and a
  reinstall.
- OIDC scopes (Sign in with Slack): `openid`.
- Bot events: `app_mention`, `message.im`, `assistant_thread_started`,
  `assistant_thread_context_changed`, `app_home_opened`, `link_shared`, `app_uninstalled`,
  `tokens_revoked`.
- Also enabled: interactivity, the slash command `/snowflake`, the message shortcut `ask_snowflake`,
  the assistant view, and the Home tab.
