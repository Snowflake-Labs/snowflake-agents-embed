# Jira troubleshooting

Errors by symptom, with the fix. Install steps: [jira-install.md](jira-install.md). Design: [jira-architecture.md](jira-architecture.md).

## How the edge gates requests

| Request | Gate | Failure |
|---|---|---|
| `POST /session/forge` (through Forge `invokeRemote`) | Forge Invocation Token: signature, `iss`, `aud` = `JIRA_FORGE_APP_ARI`, expiry, installation, environment, `jti` once | 401 bad token, 403 installation or environment, 503 Forge keys unreachable, 500 edge misconfigured |
| `/api/*` from the panel | `Origin` in `ALLOWED_ORIGIN`, then a valid `X-Edge-Session` | 403 `Forbidden origin`, 401 |
| `POST /api/jira/events` (Forge triggers) | No `Origin`, a valid token, the app token | 403, 401, 400; an ignored comment is an empty 200 |
| The container | `X-Agents-Session` = `JIRA_SHARED_SECRET` | 401 |

`npx wrangler tail agents-embed-jira` (or the Node edge's log) shows each status; the container log shows the server side
(`SYSTEM$GET_SERVICE_LOGS`, [install section 11](jira-install.md#11-operations)).

## 1. During install

<a id="j1"></a>
### J1. `Unsupported Node.js version. The CLI requires Node.js ^22.23.4 || ^24.22.1 || >=26.12.1`

The Forge CLI needs a newer Node than the one on `PATH`. Install one (`brew install node@26`) and run Forge commands, and
`deploy-forge.sh`, with it first: `PATH=/opt/homebrew/opt/node@26/bin:$PATH`. The repo itself still builds on Node 22.

<a id="j2"></a>
### J2. `Not logged in` from `forge`

`deploy-forge.sh` passes `JIRA_USERNAME` and `JIRA_API_TOKEN` as `FORGE_EMAIL` and `FORGE_API_TOKEN`. Set both in `apps/jira/.env`.
For hand-run commands, `forge login` once or export the two variables. A CLI that has never answered the usage-analytics question
exits non-zero without a terminal; `deploy-forge.sh` and `teardown.sh` answer it (`forge settings set usage-analytics false`), and
a teardown plan then shows the installation as `unknown` rather than `missing` if `forge install list` still fails.

<a id="j3"></a>
### J3. `Your app could not be found` from `forge lint` or `forge deploy`

The rendered manifest names an app your account cannot see. Run `forge register` once and set the full ARI it prints in
`JIRA_FORGE_APP_ARI`, then re-run `deploy-forge.sh`. If the app was registered under another Atlassian account, sign in as that
account or register a new app.

<a id="j4"></a>
### J4. `deploy-forge.sh` refuses to install on the site

The host is not in `JIRA_ALLOWED_SITES` (empty refuses every site). Add the bare host, e.g. `your-site.atlassian.net`. Installing
needs site admin on that site.

<a id="j5"></a>
### J5. `forge install` asks to approve scopes, or users see a consent prompt

The manifest's scopes changed (for example the JSM scopes). `deploy-forge.sh --deploy --install --upgrade` re-installs with the new
scopes. Each user consents once the first time the app calls Jira as them.

<a id="j6"></a>
### J6. `service did not reach READY` or the container restarts

Read the service log. A boot refusal names its key: `JIRA_SHARED_SECRET must be set and at least 32 characters`,
`JIRA_STATE_TABLE is required when NODE_ENV=production`, `JIRA_AUTH_MODE "keypair-service" requires JIRA_ALLOW_KEYPAIR=1`,
`JIRA_PORTAL_AGENT_FQN must be DATABASE.SCHEMA.NAME`, or `JIRA_ALLOW_TEST_JIRA_API is refused when NODE_ENV=production`. Fix it in
`.env`, then `fill-secrets.sh --apply --restart`. An arm64 image never starts: rebuild with `--platform linux/amd64`.

<a id="j7"></a>
### J7. `Worker "agents-embed-jira" was not found`

First deploy: `deploy-edge.sh --create`, then `set-edge-secrets.sh`. Another name: set `EDGE_WORKER_NAME`.

## 2. In the panel

<a id="j8"></a>
### J8. `This Jira site is not allowed to use the agent (HTTP 403).`

The token's installation is not in `JIRA_ALLOWED_INSTALLATIONS`, or its environment is not in `JIRA_FORGE_ENVIRONMENTS`. A
`development` deploy sends `DEVELOPMENT`; production sends `PRODUCTION`. A re-install gets a new id:
`deploy-forge.sh --install --upgrade --update-env` adds the current one to `JIRA_ALLOWED_INSTALLATIONS` (or read it with
`forge install list` and update `.env`), then `set-edge-secrets.sh`.

![Panel: This Jira site is not allowed to use the agent (HTTP 403)](images/jira-error-installation.png)

<a id="j9"></a>
### J9. `Jira did not confirm your sign-in (HTTP 401).`

The edge rejected the Forge token or the user's Jira token. Check, in order:

1. `JIRA_FORGE_APP_ARI` is the full `ari:cloud:ecosystem::app/<uuid>`, not the bare UUID, and matches the installed app.
2. The rendered manifest's `edge-session` endpoint has `appUserToken: enabled: true` (it does unless edited).
3. The edge and Forge clocks: the token lives about 25 s. A proxy that queues requests longer fails here.
4. Reload once: a replayed token is refused by design.

`This Forge module cannot open a chat session` (403) means the token's module key is not one of the app's chat modules: the
rendered manifest's module keys were renamed. Keep them as in `apps/jira/forge/manifest.template.yml`.

<a id="j10"></a>
### J10. `Your Jira email is hidden or not linked to a Snowflake user (HTTP 403).`

In `external-oauth` the edge needs the user's email to sign them in. Either the user sets **Email address** to visible in their
Atlassian profile (Profile, **Profile and visibility**), or you add `{"<accountId>":"<LOGIN_NAME>"}` to `JIRA_USER_MAP` and run
`set-edge-secrets.sh`. The email must equal a Snowflake `LOGIN_NAME`.

![Panel: Your Jira email is hidden or not linked to a Snowflake user (HTTP 403)](images/jira-error-email-hidden.png)

<a id="j11"></a>
### J11. The panel loads but every call fails with `Forbidden origin` (403)

`ALLOWED_ORIGIN` lacks the Custom UI's origin. In the JSM portal the panel shows `Failed to fetch`. Get the origin
(`https://<hash>.cdn.prod.atlassian-dev.net`) with `node apps/jira/e2e/find-customui-origin.mjs --site <host>` (a saved session from
`apps/jira/e2e/save-session.sh`; it prints origins only) or from the browser's network tab, add it (comma-separated, bare https
origins), `set-edge-secrets.sh` and `fill-secrets.sh --apply --restart`. Each installation has its own origin, so a second site or a
re-install needs its own entry
([architecture section 11](jira-architecture.md#11-verified-on-a-live-site)).

<a id="j12"></a>
### J12. `The agent service is unavailable (HTTP 5xx).`

- `503 Temporarily unavailable`: the edge could not reach Forge's signing keys or Jira. Retry; persistent means egress from the edge
  to `forge.cdn.prod.atlassian-dev.net` or `api.atlassian.com` is blocked.
- `500 Proxy misconfigured: <key>`: the edge lacks that setting (`missing JIRA_SHARED_SECRET`, `JIRA_OAUTH_PRIVATE_KEY`,
  `Forge app settings ...`, `JIRA_USER_MAP`). Fix `.env`, `set-edge-secrets.sh`.
- `502`: the container is down; see [J6](#j6).

<a id="j13"></a>
### J13. Signed in, but Snowflake refuses: 401 from Cortex, or `Snowflake refused the request`

The edge-signed token did not pass `JIRA_EDGE_OAUTH`. Check that the integration's issuer equals `JIRA_OAUTH_ISSUER` (default the
edge URL), its audience is your account URL, its public key is the current one (`set-edge-secrets.sh --print-public-key`; update
with `create-oauth-integration.sh --update --apply`), the user's `LOGIN_NAME` equals the email, and the user has `AGENTS_JIRA_USER`.

<a id="j14"></a>
### J14. `390422` or `network_policy_blocked` in the container log

A network policy blocks the Cortex hop: `AGENTS_JIRA_SVC` needs the pool NAT (`set-svc-network-policy.sh --nat-cidr ... --apply`), and
in `external-oauth` each user's own policy must allow it too. Change a person's policy only with their admin. The script prints
blocked addresses as candidate /24s; [spcs-nat.md](../spcs-nat.md) shows how to confirm the pool NAT from the 390422 rows and the
service log. A portal answer failing with `IP ... is not allowed` is the same for `AGENTS_JIRA_PORTAL_SVC`:
`set-svc-network-policy.sh --portal --nat-cidr ... --apply` (a re-install needs it again, because dropping the user detaches the policy).

<a id="j15"></a>
### J15. An action chip says `Action "<kind>" is not allowed.` or `Write-back is disabled by the admin ceiling.`

Write-back is default-deny ([install section 9](jira-install.md#9-write-back-and-admin-ceiling)): turn on `JIRA_ALLOW_WRITEBACK` (and
`JIRA_WRITEBACK_KINDS`), then enable the kind on the project's **Snowflake Agents** settings page. `Jira refused the change: ...` is
Jira's own permission or validation message for the person chatting.

A write chip that just sits there is waiting for **Confirm**: only navigation (`openIssue`, `searchJql`) runs by itself.

![Chat: Action "transitionIssue" is not allowed](images/jira-error-writeback-denied.png)

<a id="j16"></a>
### J16. `Only project admins can change these settings.`

Jira allows writing the settings project property only for project admins. Ask one, or grant **Administer projects**.

<a id="j17"></a>
### J17. Old UI after a redeploy

The SPA ships inside the Forge app: `deploy-forge.sh --deploy` (and the edge URL must be the one it was built with). Reload Jira.

## 3. The comment bot

<a id="j18"></a>
### J18. No reply to a comment

1. The comment must start with `JIRA_BOT_TRIGGER` (default `/snowflake`) or @mention the app. The edge drops everything else with an
   empty 200, so the Worker log shows the event and nothing in the container.
2. `JIRA_BOT_TRIGGER` must be the same on the edge and the container (`set-edge-secrets.sh` and `fill-secrets.sh` both write it).
3. A 401 from the container means `JIRA_SHARED_SECRET` differs between the edge and the container.
4. A 400 from the container means a header was missing or the token's API base was not `api.atlassian.com`.
5. The trigger must be deployed: `forge deploy` after any manifest change. `forge logs` shows deliveries and Forge retries.
6. The same comment is answered once; editing a comment does not ask again.
7. The commenter must be a Jira user: comments by JSM portal customers (`accountType` `customer`) are dropped at the edge.
8. A 403 from the edge on `/api/jira/events` means the token was not from the comment trigger (`snowflake-agents-comments`, no
   user); a 503 means the edge could not confirm the app's own account with Jira (Forge retries). An app token whose `/myself` is
   not `accountType: "app"` is dropped.

<a id="j24"></a>
### J24. On a JSM request the bot replies `On service projects I answer internal notes only...`

On a service request the bot answers only internal notes, since a public comment may come from the customer, and it always replies
as an internal note. Ask again with **Add internal note**. A reply to a comment restricted to a role or group carries the same
restriction.

<a id="j19"></a>
### J19. The bot replies `I couldn't match your Jira account to a Snowflake user because your email is hidden.`

As [J10](#j10), but the bot reads the email with the app's token, not the user's. On a live site the app's token did not see the
commenter's email although the panel (the user's own token) did, so expect this for most users: add `{"<accountId>":"<LOGIN_NAME>"}`
to `JIRA_USER_MAP` and run `set-edge-secrets.sh`. The accountId is in the user's profile URL (`/jira/people/<accountId>`).

<a id="j20"></a>
### J20. The bot replies `No Cortex Agent is set for this project.` or `This project's agent can't be used`

Set the agent on the project's settings page, or `DEFAULT_AGENT_FQN`. When `AGENT_ALLOW_LIST` is set, the agent must also be on
it.

<a id="j21"></a>
### J21. `Not applied: you don't have permission to do that in Jira (...)`

Bot write-back runs as the app, so the server checks the commenter's own permission first. The commenter needs the named Jira
permission on that issue.

## 4. The JSM portal

<a id="j22"></a>
### J22. `The customer portal is not enabled for the agent (HTTP 409).`

Set `JIRA_PORTAL_AUTH_MODE=keypair-service` on the edge and the container, with the portal user and agent
([install section 13](jira-install.md#13-comment-bot-and-jsm-portal)). The edge takes the portal surface from the module key Forge
signs into the token, so the portal panel gets this 409 whenever the portal is off, whatever the SPA sends.

<a id="j23"></a>
### J23. Portal chat fails with `Agent not allowed` (403) or a thread `Not found` (404)

The portal runs only `JIRA_PORTAL_AGENT_FQN`, and each customer sees only their own threads. A 404 on a thread the customer started
means its ownership record was lost (in-memory state after a restart, or past the 200 most recent threads): start a new
conversation. Use `JIRA_STATE_TABLE` in production.
