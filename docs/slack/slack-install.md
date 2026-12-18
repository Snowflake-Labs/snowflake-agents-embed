# Install Snowflake Agents for Slack

This guide installs the Slack host on Path A: you own the SPCS service, the edge (Cloudflare Worker or self-hosted Node) and
the Slack app. There is no Native App (Path B) for Slack. The design is in [slack-architecture.md](slack-architecture.md);
fixes are in [slack-troubleshooting.md](slack-troubleshooting.md). Cortex Code can drive this guide with the
[`slack-deploy`](../../skills/slack-deploy/SKILL.md) skill.

Every script reads only `apps/slack/.env`. The scripts are not executable: run them with `bash`. With `snow`, put `-c <conn>`
after the subcommand (`snow sql -c dev -f …`). Scripts that take `-c` pass it through.

![App Home](images/slack-home.png)

## Contents

1. [Extra prerequisites](#1-extra-prerequisites)
2. [Platform constraints](#2-platform-constraints)
3. [Install (Path A)](#3-install-path-a)
4. [Host artifact: the Slack app](#4-host-artifact-the-slack-app)
5. [Auth modes](#5-auth-modes)
6. [Network modes](#6-network-modes)
7. [Write-back and admin ceiling](#7-write-back-and-admin-ceiling)
8. [Verify](#8-verify)
9. [Operations](#9-operations)
10. [Tear down](#10-tear-down)
- [Appendix A. Self-hosted Node edge](#appendix-a-self-hosted-node-edge)
- [Appendix B. Local dev with Socket Mode](#appendix-b-local-dev-with-socket-mode)
- [Appendix C. e2e and docs capture](#appendix-c-e2e-and-docs-capture)

## 1. Extra prerequisites

On top of the shared prerequisites in [install-guide.md](../install-guide.md):

- A warehouse for the state table (`SLACK_QUERY_WAREHOUSE`) and a Cortex agent (`DEFAULT_AGENT_FQN`, `db.schema.agent`).
- `python3`, `jq`, `curl`, Docker, Node 20+ and `npm ci` at the repo root.
- A Cloudflare account and `npx wrangler login`. Decide the edge URL now (`https://agents-embed-slack.<subdomain>.workers.dev`
  or a custom domain): the Slack manifest is rendered with it. `pages.dev` hosts are rejected.
- A Slack **dev workspace** where you can install apps. Do not start in a production workspace: the app's events and slash
  command reach your edge as soon as it is installed. Create an **app configuration token** at
  <https://api.slack.com/apps> (Your App Configuration Tokens) for `SLACK_CONFIG_TOKEN`. It expires after 12 hours; generate a
  new one when `create-app.sh` fails with an expired token.

Copy `apps/slack/.env.example` to `apps/slack/.env` (untracked). If you keep install keys in a repo-root `.env`,
`bash apps/slack/scripts/sync-env.sh` maps them in (`--check` lists what is still unset, `--force` overwrites).
`bash apps/slack/scripts/validate-env.sh` checks `.env` read-only at any point; `--live` adds only an edge `/healthz` probe (it
cannot detect a bad `SPCS_PAT`; neither can `smoke-test.sh`, so ask the app a question).

Two keys are required in every mode:

- `SLACK_TEAM_ID` (`T…` or `E…`): the server drops events from any other workspace, and the edge pins Sign in with Slack
  to it. The server, the edge and the scripts refuse to start without it.
- `SLACK_SHARED_SECRET` (32+ characters): the edge sends it to the server as `X-Agents-Session` on every forwarded request.
  `set-edge-secrets.sh` generates it if absent; `fill-dev-secrets.sh` writes the same value to the service.

## 2. Platform constraints

- **One workspace per install.** The server serves only `SLACK_TEAM_ID`. Enterprise Grid org-wide installs are not supported.
- **Slack must reach the edge publicly.** Events, interactivity and the slash command are webhooks from Slack's servers, so the
  edge's `/api/slack/*` paths stay public in every network mode ([§ 6](#6-network-modes)).
- **The 3 second ack.** Slack retries a webhook that is not acked within 3 s. The server acks before any network I/O and does
  the work afterwards, so a slow turn never causes a retry ([R1](slack-troubleshooting.md#r1), [R9](slack-troubleshooting.md#r9)).
- **Durable state in production.** Event dedupe, token revocation, threads, agent choices and write-back settings live in
  `SLACK_STATE_TABLE` ([§ 9.2](#92-state-table)). With `NODE_ENV=production` the server refuses to start without it, unless
  `SLACK_SINGLE_REPLICA=1`.
- **Code lifetimes.** The sign-in link the bot posts is valid for 600 s and works once. The one-time `/#code=` the edge hands the
  web SPA after Sign in with Slack is valid for 60 s and is spent at `/session/redeem`. An edge session first signed in more than
  12 h ago must sign in again.

## 3. Install (Path A)

Run every command from the repo root. Replace `dev` with your `snow` connection.

### 3.1 Bootstrap Snowflake

```bash
snow sql -c dev -f apps/slack/scripts/bootstrap-dev-spcs.sql
```

This creates `AGENTS_SLACK_APP_DB` (schemas `PUBLIC`, `CONFIG`, `STATE`), `IMAGE_REPO`, compute pool `AGENTS_SLACK_APP_POOL`,
egress rules `SF_EGRESS` and `SLACK_EGRESS` (`slack.com`, `files.slack.com`, `hooks.slack.com`), the integration
`AGENTS_SLACK_EAI`, placeholder secrets in `CONFIG`, the table `STATE.SLACK_STATE`, role `AGENTS_SLACK_USER` and service user
`AGENTS_SLACK_SVC`.

### 3.2 Create the Slack app

Set `EDGE_PUBLIC_URL` (bare https origin) and `SLACK_CONFIG_TOKEN`, then:

```bash
bash apps/slack/scripts/create-app.sh --dry-run   # print the rendered manifest
bash apps/slack/scripts/create-app.sh
```

It renders `apps/slack/slack-manifest.template.json` and calls `apps.manifest.create`. Set `SLACK_APP_ID` from its output.
Slack cannot verify the request URL yet; that is expected until the edge is deployed (3.8). Set the write-back ceiling
([§ 7](#7-write-back-and-admin-ceiling)) before this step if you want `createCanvas`: the script adds the `canvases:write` scope
only when the ceiling allows it.

A manifest cannot set the app icon. Upload the Snowflake Agents logo (`apps/slack/icon.png`, 1024x1024) with:

```bash
bash apps/slack/scripts/create-app.sh --icon
```

It calls `apps.icon.set` with `SLACK_CONFIG_TOKEN` and `SLACK_APP_ID`. If Slack refuses the token, upload the file by hand
under **Basic Information**, **Display Information**, **App icon**. Slack accepts 512 to 2000 px square images.

### 3.3 Install the app and copy credentials

In the app's settings at <https://api.slack.com/apps>, click **Install to Workspace**, then copy into `apps/slack/.env`:

| From | Key |
|---|---|
| Basic Information, Signing Secret | `SLACK_SIGNING_SECRET` |
| Basic Information, Client ID and Client Secret | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` |
| OAuth & Permissions, Bot User OAuth Token (`xoxb-`) | `SLACK_BOT_TOKEN` |
| `auth.test` with the bot token: `user_id`, `team_id` | `SLACK_BOT_USER_ID`, `SLACK_TEAM_ID` |

### 3.4 Service PAT and service-user network policy

```bash
bash apps/slack/scripts/mint-svc-pat.sh -c dev            # plan
bash apps/slack/scripts/mint-svc-pat.sh -c dev --apply
```

This mints `AGENTS_SLACK_INGRESS_PAT` on `AGENTS_SLACK_SVC` with `ROLE_RESTRICTION = 'AGENTS_SLACK_USER'` and
`DAYS_TO_EXPIRY = 90` (`--days N` to change) and writes it to `.env` as `SPCS_PAT` without echoing it. It refuses when
`SPCS_PAT` is set or the token exists; `--replace` removes the old token first. Never mint the edge PAT without
`ROLE_RESTRICTION`.

```bash
bash apps/slack/scripts/set-svc-network-policy.sh -c dev            # plan
bash apps/slack/scripts/set-svc-network-policy.sh -c dev --apply
```

This creates or alters `AGENTS_SLACK_INGRESS_POLICY` (Cloudflare IPv4 ranges, the SPCS NAT /24 and any existing entries) and
sets it on `AGENTS_SLACK_SVC`. It never touches the account policy. The NAT /24 shows up in `LOGIN_HISTORY` only after the
service has run; on a first install pass `--nat-cidr <cidr>`, or re-run this step after the first turn ([§ 8](#8-verify)).
The script prints blocked IPs as candidates and adds them only with `--nat-cidr` or `--allow-observed`.

### 3.5 Snowflake OAuth integration (`snowflake-oauth` only)

```bash
bash apps/slack/scripts/create-oauth-integration.sh -c dev            # plan
bash apps/slack/scripts/create-oauth-integration.sh -c dev --apply
```

This creates `AGENTS_SLACK_OAUTH` (`OAUTH_CLIENT = CUSTOM`, redirect `${EDGE_PUBLIC_URL}/link/callback`, 30-day refresh
tokens, any-role mode off, `AGENTS_SLACK_USER` pre-authorized, and ACCOUNTADMIN, ORGADMIN, SECURITYADMIN and SYSADMIN blocked;
`CREATE … IF NOT EXISTS` never changes an existing one). Keep `SNOWFLAKE_OAUTH_SCOPE=session:role:AGENTS_SLACK_USER` in `.env`
and grant `AGENTS_SLACK_USER` to each user's Snowflake login and sets its network policy (`--network-policy NAME`, default
`AGENTS_SLACK_INGRESS_POLICY`, which 3.4 must have created). Read the client id and secret with
`SYSTEM$SHOW_OAUTH_CLIENT_SECRETS('AGENTS_SLACK_OAUTH')`, as the script prints, into `SNOWFLAKE_OAUTH_CLIENT_ID` and
`SNOWFLAKE_OAUTH_CLIENT_SECRET`; keep them out of logs. For `external-oauth`, see [§ 5](#5-auth-modes).

### 3.6 Fill the service secrets

```bash
bash apps/slack/scripts/fill-dev-secrets.sh -c dev
```

It writes the `CONFIG` secrets (signing secret, bot token, shared secret, agent FQN, team and bot user id, allow list,
channel admins and the rest) from `.env`, through a temp file that is removed on exit. `--output FILE` writes the SQL
without applying it. It never echoes values.

### 3.7 Push the image and create the service

The first install has no service yet, so `deploy-spcs.sh` cannot roll it. Push the image, then create the service:

```bash
bash apps/slack/scripts/push-dev-image.sh -c dev
```

Copy `apps/slack/scripts/create-dev-service.sql`, replace `REPLACE_WITH_SLACK_QUERY_WAREHOUSE`, `REPLACE_WITH_SLACK_AUTH_MODE`
and `REPLACE_WITH_EDGE_PUBLIC_URL` (no script renders it), add the write-back keys to its `env:` block if you want write-back
([§ 7](#7-write-back-and-admin-ceiling)), and run it with `snow sql -c dev -f <copy>`. Do not commit the copy. It grants the
warehouse to `SYSADMIN` and creates `AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK` with `QUERY_WAREHOUSE` and
`SLACK_STATE_TABLE = AGENTS_SLACK_APP_DB.STATE.SLACK_STATE`. Set `SPCS_BASE` from
`SHOW ENDPOINTS IN SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK` (the `https://` ingress URL).

For every later code change, roll the existing service onto a new image digest:

```bash
bash apps/slack/scripts/deploy-spcs.sh -c dev        # runs validate-env.sh first (--skip-validate), then smoke-test.sh
```

`--no-build` reuses the local image. The roll reads the live spec (`DESCRIBE SERVICE`) and swaps only the image digest, so env
you added at create time is kept.

### 3.8 Deploy the edge Worker

Create the KV namespace once and put its id in `.env`:

```bash
cd packages/slack-edge && npx wrangler kv namespace create BOT_LINKS
# copy the id into apps/slack/.env as SLACK_KV_NAMESPACE_ID
```

`wrangler.jsonc` keeps its `REPLACE_*` placeholders; `deploy-edge.sh` renders a temp config with the real ids. Then:

```bash
bash apps/slack/scripts/set-edge-secrets.sh --create   # --create only the first time; generates EDGE_SESSION_SECRET, BOT_LINK_SECRET and SLACK_SHARED_SECRET if absent
bash apps/slack/scripts/deploy-edge.sh                 # builds the SPA, deploys per NETWORK_MODE
```

`deploy-edge.sh` also takes `--create` (first deploy), `--no-build`, `--public` and `--privatelink`. The Worker name is
`EDGE_WORKER_NAME` (default `agents-embed-slack`). Re-run `set-edge-secrets.sh` after any secret changes in `.env`, and re-run
`fill-dev-secrets.sh` if it generated `SLACK_SHARED_SECRET`, so the service holds the same value.

### 3.9 Update the app and verify the request URL

```bash
bash apps/slack/scripts/create-app.sh --update
```

This pushes the manifest again with `apps.manifest.update`, so Slack re-verifies the events URL against the live edge. If
scopes changed, reinstall the app from its settings page. In Event Subscriptions the request URL should show **Verified**.

## 4. Host artifact: the Slack app

The host artifact is the Slack app built from `apps/slack/slack-manifest.template.json`, plus the web SPA the edge serves at
`EDGE_PUBLIC_URL`. The app has a DM, @mentions in channels, the assistant pane, App Home and the `/snowflake` command. The
manifest points events and the slash command at `${EDGE_PUBLIC_URL}/api/slack/events` and interactivity at
`/api/slack/interactivity`.

Bot scopes: `app_mentions:read`, `assistant:write`, `chat:write`, `commands`, `files:write`, `im:history`, `links:read`,
`links:write`, `users:read`, plus `canvases:write` when the write-back ceiling allows `createCanvas`. User scope: `openid`
(Sign in with Slack).

**Upgrading an existing install.** Earlier manifests also asked for `channels:history`, `groups:history` and `mpim:history`.
An installed app keeps its old scopes until you run `create-app.sh --update` and then reinstall the app from its settings page
(**Install App**, **Reinstall to Workspace**). Do the same after changing the write-back ceiling, so `canvases:write` is added or
dropped. If the Bot User OAuth Token changes after the reinstall, update `SLACK_BOT_TOKEN` in `.env`, run
`fill-dev-secrets.sh` and restart the service.

To change the edge URL, set `EDGE_PUBLIC_URL`, run `create-app.sh --update`, and update the OAuth redirect (3.5).

## 5. Auth modes

`SLACK_AUTH_MODE` decides whose Snowflake credential runs each turn. Set the same value on the service (create-time spec), the
edge (`set-edge-secrets.sh`) and, for the Node edge, `VITE_SLACK_AUTH_MODE` at build time.

| Mode | Credential for a turn | Extra setup |
|---|---|---|
| `snowflake-oauth` (default) | Each user's Snowflake OAuth token, from a one-time account link | `create-oauth-integration.sh`; `SNOWFLAKE_OAUTH_CLIENT_ID`/`_SECRET` |
| `external-oauth` | Each user's Entra access token; External OAuth maps `upn` to `LOGIN_NAME` | An Entra app and External OAuth integration; `EXTERNAL_OAUTH_*` keys ([authentication-patterns.md](../authentication-patterns.md)) |
| `pat` | The service PAT; every Slack user shares one Snowflake identity | `SNOWFLAKE_PAT` |
| `keypair-service` | A key-pair JWT for the service user | `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE`, `SLACK_ALLOW_KEYPAIR=1` |
| `local-pat` | `SNOWFLAKE_PAT`; refused with `NODE_ENV=production` or a non-loopback bind | Local dev only |

In the per-user modes a user with no link gets a private "Sign in" button the first time. The link opens Sign in with Slack,
then Snowflake (or Entra), and ends on "Linked, return to Slack".

![Sign-in prompt](images/slack-signin.png)

![Link complete](images/slack-link-complete.png)

In the service modes the web SPA still requires Sign in with Slack, so only members of `SLACK_TEAM_ID` reach it, and history is
not per user. `/snowflake signout` unlinks a user in the per-user modes.

**Guests and Slack Connect users are refused in every mode.** Workspace guests (single- and multi-channel) and people from other
organizations in a Slack Connect channel get a private "available only to full members of this workspace" reply, from the bot and
from the web SPA (403). Set `SLACK_ALLOW_GUESTS=1` or `SLACK_ALLOW_EXTERNAL_USERS=1` in the service spec only if they should reach
the agent. The check uses `users.info` (the bot's existing `users:read` scope).

> **Service modes: anyone who can reach the bot or the edge as a workspace member uses the service identity.** Every member of
> `SLACK_TEAM_ID` runs as that one Snowflake user, in every channel the bot is in. Grant its role only what every member may see,
> mint the PAT with `ROLE_RESTRICTION`, keep `SLACK_ALLOW_GUESTS` and `SLACK_ALLOW_EXTERNAL_USERS` off, and put the edge's SPA
> routes behind Cloudflare Access or an IP allowlist where you can (the Slack webhook paths must stay reachable from Slack).

## 6. Network modes

`NETWORK_MODE` selects how the edge reaches SPCS. Slack's webhooks reach the edge over the public internet in every mode, and
the edge checks the Slack signature in every mode.

| `NETWORK_MODE` | Edge to SPCS | Worker deploy |
|---|---|---|
| `public` (default) | The public SPCS ingress URL (`SPCS_BASE`) | default env |
| `hybrid` | The private ingress through the `SPCS_VPC` Workers VPC binding | `--env privatelink`, needs `SPCS_VPC_SERVICE_ID` |
| `privatelink` | Same as `hybrid`; fails closed if the binding is missing | `--env privatelink`, needs `SPCS_VPC_SERVICE_ID` |

`deploy-edge.sh` and `set-edge-secrets.sh` read `NETWORK_MODE`. `deploy-edge.sh --public` or `--privatelink` overrides it for one
run; there is no `--hybrid` flag. `hybrid` and `privatelink` are untested for Slack. The private setup is in
[slack-private-connectivity.md](slack-private-connectivity.md).

## 7. Write-back and admin ceiling

The agent can act in Slack by emitting a fenced `slack-action` block. Write-back is default-deny: an action runs only when the
admin ceiling and the conversation's own setting both allow its kind. Each block runs once, automatically, with no confirm step.

| Kind | Effect |
|---|---|
| `postMessage` | Posts a message here, or in a listed channel |
| `scheduleMessage` | Schedules a message 60 s to 120 days ahead |
| `createCanvas` | Creates a canvas shared with the asker (needs `canvases:write`) |
| `openUrl` | Shows an "Open" button for an https URL |

**Ceiling (server env, set by the admin).**

| Key | Meaning |
|---|---|
| `SLACK_ALLOW_WRITEBACK` | `1` turns the ceiling on. Unset or `0`: nothing runs anywhere |
| `SLACK_WRITEBACK_KINDS` | Comma-separated kinds the ceiling allows. Empty means all four |
| `SLACK_WRITEBACK_CHANNELS` | Comma-separated `C…`/`G…` ids that `postMessage` and `scheduleMessage` may target besides the current conversation |
| `SLACK_CHANNEL_ADMINS` | User ids that can change write-back (and the default agent) in a channel, besides workspace admins and owners |

On SPCS, add the first three to the `env:` block of your `create-dev-service.sql` copy (3.7); the shipped spec does not set them.
`SLACK_CHANNEL_ADMINS` goes through `fill-dev-secrets.sh`. After changing `SLACK_WRITEBACK_KINDS`, re-run
`create-app.sh --update` and reinstall ([§ 4](#4-host-artifact-the-slack-app)).

**Per-conversation setting (set by users).** With no setting, nothing runs.

```
/snowflake writeback postMessage,createCanvas   # allow these kinds here
/snowflake writeback all                        # allow every kind the ceiling allows (also: on, *)
/snowflake writeback off                        # turn it off here (also: none)
/snowflake writeback                            # show the current setting
```

In a channel only workspace admins, owners and `SLACK_CHANNEL_ADMINS` can change it; anyone else gets "Only workspace admins can
turn on write-back in a channel." In a DM each user sets their own. App Home also shows "*Write-back in DMs* is on/off" with a
**Turn on** or **Turn off** button; **Turn on** allows every kind the ceiling allows in the user's DMs. When the ceiling is off,
the command answers "Write-back is turned off for this workspace."

The effective kinds are the ceiling ∩ the setting. Each action reports its result under the answer: ":white_check_mark: Posted
the message here." or ":no_entry_sign: Not applied (postMessage): …". A block that already ran is not run again ("Already
applied."). Denied and failed actions are listed in [slack-troubleshooting.md](slack-troubleshooting.md#r12).

![Write-back applied](images/slack-writeback-applied.png)

![Write-back in a DM, turned on from App Home](images/slack-writeback.gif)

## 8. Verify

```bash
CONN=dev bash apps/slack/scripts/smoke-test.sh
```

It waits up to `SMOKE_WAIT_S` (default 120) for the edge to answer cleanly, then checks `/healthz` is 200, an unsigned webhook
is 401, `/api/agents` without an Origin is 403 and without a session is 401, and `/api/token` is 404. With `CONN` set and `snow`
on the path it also checks that the service is `READY` (or set `SERVICE`; with neither it skips that check). It takes an edge URL
as its only argument, which wins over `EDGE_PUBLIC_URL` (env, then `.env`), and has no `-c` flag.

Then in Slack:

1. **DM** the app with a question. In a per-user mode the first message returns the "Sign in" button ([§ 5](#5-auth-modes)). Ask
   again; the answer streams in the thread, with charts as images.
2. **@mention** the app in a channel it has been added to (`/invite @<app>`). It answers in a thread.
3. **Assistant pane**: open the app from the top bar. It shows the agent's sample questions as suggested prompts.
4. **App Home**: the Home tab shows the current agent, the agents you can pick, a sign-in button when you are not linked, the
   write-back toggle and a link to the web SPA.
5. **`/snowflake`**: `help`, `agents`, `starters`, `<question>`, `writeback`, and `signout` (per-user modes). Run it in a
   channel or another DM: Slack does not run slash commands in threads, and with the assistant view the app's DM Chat tab
   is one ([R9](slack-troubleshooting.md#r9)).
6. **Web SPA**: open `EDGE_PUBLIC_URL`, or click "Open full analysis" under an answer. Sign in with Slack, then chat.

![DM answer](images/slack-dm-answer.png)

![Chart answer](images/slack-chart.png)

![Assistant pane](images/slack-assistant-pane.png)

![Agent picker](images/slack-agent-picker.png)

![Web SPA](images/slack-spa-chat.png)

If the service policy was set without the NAT /24, re-run `set-svc-network-policy.sh -c dev` now that the service has
logged in, check the candidate /24 it prints is the pool NAT, and apply it with `--nat-cidr <cidr> --apply`.

The bot e2e (`bot` project, [Appendix C](#appendix-c-e2e-and-docs-capture)) drives the same checks in app.slack.com: DM answer,
sign-in, `/snowflake`, assistant pane and write-back. It touches the shared dev workspace and Snowflake; ask before you run it.

## 9. Operations

### 9.1 Channel default agents

In a channel the agent is the channel default, then `DEFAULT_AGENT_FQN`. In a DM or the assistant pane it is the user's own
choice, then `DEFAULT_AGENT_FQN`.

```
/snowflake channel-agent <db.schema.agent>    # set the default for this channel
/snowflake channel-agent reset                # clear it
```

Only workspace admins and owners, and user ids in `SLACK_CHANNEL_ADMINS`, can set it. `AGENT_ALLOW_LIST` limits which agents
anyone can choose.

### 9.2 State table

`SLACK_STATE_TABLE` (`AGENTS_SLACK_APP_DB.STATE.SLACK_STATE`) holds threads, agent choices, channel defaults, write-back
settings and these claims:

- **Event claim** (`event:<team>:<event_id>`, 1 h). After the ack, each replica claims the event with a `MERGE`; exactly one wins
  and runs the turn. Slack retries and duplicate deliveries are dropped across replicas and restarts.
- **Write-back claim** (24 h). Each `slack-action` block is claimed once per answer, so a re-render never repeats an action.
- **Revocation** (`install:<team>`). On `tokens_revoked` or `app_uninstalled` the server stores a fingerprint of the revoked bot
  token, and every replica stops using it, including after a restart. Installing a new `SLACK_BOT_TOKEN` clears it, because the
  fingerprint no longer matches.

The service writes the table with its SPCS token through the SQL API, so it needs `QUERY_WAREHOUSE`. With
`NODE_ENV=production` and no `SLACK_STATE_TABLE` the server refuses to start; `SLACK_SINGLE_REPLICA=1` accepts in-memory state
for a single replica that you accept losing on restart.

### 9.3 Rotation

- **Service PAT** (90 days): `mint-svc-pat.sh -c dev --apply --replace`, then `set-edge-secrets.sh`.
- **Edge secrets**: remove `EDGE_SESSION_SECRET` or `BOT_LINK_SECRET` from `.env` and re-run `set-edge-secrets.sh`. A new
  session secret signs everyone out of the SPA; a new link secret invalidates stored account links.
- **`SLACK_SHARED_SECRET`**: change it in `.env`, run `fill-dev-secrets.sh` and `set-edge-secrets.sh`, then restart the service.
  Requests fail with 401 until both sides match.
- **Bot token or signing secret**: update `.env`, run `fill-dev-secrets.sh` (and `set-edge-secrets.sh` for the signing secret),
  then restart the service.

### 9.4 Rate limits

The edge limits webhooks to 600 per 60 s per workspace (the excess is acked with an empty 200 and dropped) and `/api/*` to 120
per 60 s per user (429 with `Retry-After: 60`). The Worker uses the `RATE_LIMIT_WEBHOOK` and `RATE_LIMIT_API` bindings, which
count per Cloudflare location and are approximate. The server retries a Slack 429 twice, honoring `Retry-After` up to 30 s. See
[R13](slack-troubleshooting.md#r13).

<a id="8-tear-down"></a>

## 10. Tear down

```bash
bash apps/slack/scripts/teardown.sh plan -c dev                 # read-only: lists each object as exists or missing
bash apps/slack/scripts/teardown.sh down --yes -c dev           # drops them
```

`down` needs `--yes` and checks the account first. It drops, in order: the Worker and its KV namespace (skip with
`--keep-worker`), the service, the compute pool, the EAI, the egress rules, `AGENTS_SLACK_OAUTH`, the database (and with it the
state table), the user and the role. It leaves the Slack app and `AGENTS_SLACK_INGRESS_POLICY` in place: delete the app from its
settings page (Basic Information, Delete App) and drop the policy by hand once nothing uses it. The
[`slack-teardown`](../../skills/slack-teardown/SKILL.md) skill wraps this with confirmation.

<a id="7-self-hosted-node-edge"></a>

## Appendix A. Self-hosted Node edge

The Node edge replaces the Worker on a host you run (VM, container platform). Links and spent codes are stored in SQLite under
`DATA_DIR` (default `/data`), so mount a persistent volume. Rate limits are counted in memory. The
[`slack-deploy-edge-node`](../../skills/slack-deploy-edge-node/SKILL.md) skill walks through it.

```bash
docker build -f apps/slack/edge.Dockerfile --build-arg VITE_SLACK_AUTH_MODE=snowflake-oauth -t agents-slack-edge .
# edge.env: the Self-hosted Node edge section of apps/slack/.env.example, uncommented and filled; never commit it
docker run -d --name slack-edge --restart unless-stopped --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp -v slack-edge-data:/data \
  --env-file edge.env -p 8080:8080 agents-slack-edge
curl -fsS http://127.0.0.1:8080/healthz             # ok
```

- `VITE_SLACK_AUTH_MODE` must match `SLACK_AUTH_MODE`.
- The edge refuses to boot without `SLACK_SIGNING_SECRET`, `SLACK_SHARED_SECRET` or `SLACK_TEAM_ID`. `EDGE_SESSION_SECRET`,
  `BOT_LINK_SECRET` and `SLACK_SHARED_SECRET` must be at least 32 characters; the per-user modes need `BOT_LINK_SECRET`.
- Put TLS in front (reverse proxy or load balancer) and set `TRUSTED_PROXY_HOPS` to the number of proxies.
- Set `EDGE_PUBLIC_URL` and `ALLOWED_ORIGIN` to the public https origin, then run `create-app.sh --update` and update the
  OAuth redirect so Slack and Snowflake point at the new host. Extend `AGENTS_SLACK_INGRESS_POLICY` with the host's egress
  IP (it holds Cloudflare ranges by default).

To run it without Docker: `npm run build -w packages/slack`, then `npm start -w packages/slack-edge` with the same env and
`SLACK_DIST_ROOT` pointing at the built SPA.

## Appendix B. Local dev with Socket Mode

Socket Mode skips the edge: the server opens a WebSocket to Slack with an app-level token. It accepts only the service modes
(`local-pat`, `pat`, `keypair-service`); the per-user modes need the edge for account linking.

1. In the app settings, enable Socket Mode and create an app-level token with `connections:write` (`xapp-`).
2. Uncomment the Local development section of `apps/slack/.env.example` in `apps/slack/.env` (the server reads only that file; shell variables
   override it) and set `SLACK_TRANSPORT=socket`, `SLACK_APP_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`,
   `SLACK_SHARED_SECRET`, `SLACK_TEAM_ID`, `SLACK_AUTH_MODE=local-pat`, `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_USER`, `SNOWFLAKE_PAT`,
   `DEFAULT_AGENT_FQN`.
3. Run `npm run dev:slack-server`. `npm run dev:slack` serves the SPA on port 5177 and `npm run dev:slack-edge` runs the Node
   edge.

The server refuses Socket Mode when `NODE_ENV=production`. Without `SLACK_STATE_TABLE` it keeps state in memory. Turn Socket
Mode off again before you point the app at a deployed edge, or Slack keeps sending events to the socket.

## Appendix C. e2e and docs capture

The Playwright suite is `apps/slack/e2e/playwright.config.ts`. It reads `apps/slack/.env.test` (from `.env.test.example`), then
`.env.e2e.<mode>`.

| Project | Needs | Covers |
|---|---|---|
| `edge-local` (`npm run e2e:slack:pr`) | Nothing; dummy secrets | The real Node edge in front of a stub upstream: signatures, team pin, sessions, codes, boot refusals |
| `features-local-pat` (`E2E_SLACK_LOCAL=1`) | `SNOWFLAKE_*` in `.env.test` | Shared F1 to F10 against slack-server on 127.0.0.1:3018 behind the Node edge on :5177 |
| `features` | A deployed edge; `EDGE_PUBLIC_URL`, `SLACK_TEAM_ID`, `SLACK_E2E_USER_ID`, `EDGE_SESSION_SECRET` | Shared F1 to F10 in the deployed SPA |
| `setup`, `bot` | A saved app.slack.com login; `SLACK_E2E_CHANNEL_ID` | DM answer, sign-in, `/snowflake`, assistant pane, write-back |

`features`, `setup` and `bot` touch the shared Snowflake account, Cloudflare and the dev workspace; ask before you run them.

The images in this guide come from `apps/slack/e2e/playwright.capture.config.ts`; see [README.md](README.md#regenerating-the-images).
Error screens are in [slack-troubleshooting.md](slack-troubleshooting.md).
