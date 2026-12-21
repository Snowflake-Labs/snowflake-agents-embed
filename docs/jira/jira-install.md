# Jira install guide

Install Snowflake Agents for Jira (Unofficial) on a Jira Cloud site: an SPCS service, an edge (Cloudflare Worker or
self-hosted Node) and a Forge app installed privately with the Forge CLI. Design and security reasoning:
[jira-architecture.md](jira-architecture.md). Errors by symptom: [jira-troubleshooting.md](jira-troubleshooting.md) (J1 onwards).

Every script reads only `apps/jira/.env` (copy [`.env.example`](../../apps/jira/.env.example)). Scripts fail loudly, never print a
secret and never change an existing resource without an explicit flag. Live steps touch shared Snowflake, Cloudflare and your
Jira site.

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Platform constraints](#2-platform-constraints)
3. [How it fits together](#3-how-it-fits-together)
4. [Install (Path A)](#4-install-path-a)
5. [Updates](#5-updates)
6. [Per-environment checklist](#6-per-environment-checklist)
7. [Auth modes](#7-auth-modes)
8. [Network modes](#8-network-modes)
9. [Write-back and admin ceiling](#9-write-back-and-admin-ceiling)
10. [Verify](#10-verify)
11. [Operations](#11-operations)
12. [Tear down](#12-tear-down)
13. [Comment bot and JSM portal](#13-comment-bot-and-jsm-portal)
- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e and live integration tests](#appendix-b-e2e-and-live-integration-tests)
- [Appendix C. Environment reference](#appendix-c-environment-reference)

## 1. Prerequisites

**Atlassian**

1. A Jira Cloud site where you are a site admin (installing a Forge app needs it).
   - No site yet: get a free developer site at <https://go.atlassian.com/cloud-dev> (Jira, JSM and Confluence, 5 users), or run
     `forge site provision`.
   - For the JSM customer portal (optional, section 13), add **Jira Service Management** to the site: admin.atlassian.com,
     **Apps** (formerly **Products**), **Add app**, **Jira Service Management**, pick the site, choose **Free**. A Standard trial
     works too; downgrade to Free before it ends if you do not want to pay.
   - A sandbox (admin.atlassian.com, **Apps**, **Sandboxes**) exists only for Premium or Enterprise apps. Live tests run only
     on a sandbox (Appendix B), never on the site of the demo install. A JSM sandbox needs JSM Premium, so the JSM specs may
     instead use their own `SFJSM*` projects on the site that has JSM (`JIRA_E2E_JSM_SITE`); they touch nothing else there.
2. An Atlassian API token for the Forge CLI and REST checks: <https://id.atlassian.com/manage-profile/security/api-tokens>. The
   scripts pass `JIRA_USERNAME` and `JIRA_API_TOKEN` to the CLI as `FORGE_EMAIL` and `FORGE_API_TOKEN`, so nothing is stored in
   your keychain.
3. Optional: an organization admin API key (admin.atlassian.com, **Organisation settings**, **API keys**) and the organization id,
   as `JIRA_API_KEY` and `JIRA_ORGANISATION_ID`. `validate-env.sh --live` uses them, read-only, to confirm the site belongs to your
   org and runs Jira. They are never deployed.
4. The Forge CLI: `npm install -g @forge/cli`. **It needs Node 22.23.4 or newer (or 24.22.1+).** `node --version` older than that
   fails with `Unsupported Node.js version`; on macOS, `brew install node@26` and put `/opt/homebrew/opt/node@26/bin` first on
   `PATH` for Forge commands. `deploy-forge.sh` checks this.

**Snowflake and Cloudflare**

5. ACCOUNTADMIN on the Snowflake account (or someone who can run [`bootstrap-snowflake.sql`](../../apps/jira/scripts/bootstrap-snowflake.sql)),
   a Cortex Agent the users can run, and the `snow` CLI with a connection.
6. A Cloudflare account with `wrangler` logged in (`npx wrangler login`), or a host for the Node edge (section 8,
   [`jira-deploy-edge-node`](../../skills/jira-deploy-edge-node/SKILL.md)).
7. Docker with `linux/amd64` builds for the SPCS image.

**Users**

8. In `external-oauth` (the default), each Jira user needs a Snowflake user whose `LOGIN_NAME` equals their Atlassian email, and
   that email must be visible to apps (Atlassian profile, **Email address** visibility), or a `JIRA_USER_MAP` entry. Give those
   users the role `AGENTS_JIRA_USER` and keep their network policies restricted, but allowing the SPCS NAT range the container
   calls Cortex from (the first chat otherwise fails with `390422`; the log names the address, see [spcs-nat.md](../spcs-nat.md)).

## 2. Platform constraints

- **Forge only.** Atlassian Connect takes no new apps. The app is installed privately (Forge CLI or a distribution link), not
  listed on the Marketplace.
- **Not "Runs on Atlassian".** The app has egress to your edge, which is expected for anything that calls Snowflake.
- **Jira Cloud only.** Jira Data Center has no Forge and is not supported.
- **No microphone** in the Custom UI iframe, so dictation is off.
- **Forge licence.** `@forge/bridge` is under the Atlassian Developer Terms. The repo only depends on it; your build bundles it.
- **Limits.** Forge remote calls time out at 25 s and trigger deliveries at 5 s. The chat stream bypasses both (it goes straight
  to the edge), and the bot acks at once and replies later.

## 3. How it fits together

```
Forge Custom UI (Jira)  --invokeRemote: FIT-->  edge /session/forge  --> sealed edge session
Forge Custom UI         --SSE + session------>  edge /api/*          --> SPCS jira-server --> Cortex Agents
Forge comment trigger   --FIT, app token---->   edge /api/jira/events --> SPCS (ack, reply in a comment)
Snowflake               <-- JIRA_EDGE_OAUTH trusts the edge's RSA key (external-oauth)
```

![The Snowflake Agent issue panel answering a question about the issue](images/jira-issue-panel.png)

| Object | Name |
|---|---|
| Database, pool, service | `AGENTS_JIRA_APP_DB`, `AGENTS_JIRA_APP_POOL`, `AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA` (image `agents-jira-app`) |
| Roles | `AGENTS_JIRA_USER` (chat users, the PAT's restriction), `AGENTS_JIRA_PORTAL` (portal identity) |
| Users | `AGENTS_JIRA_SVC` (owns `SPCS_PAT`), `AGENTS_JIRA_PORTAL_SVC` (portal keypair) |
| Integrations | `JIRA_EDGE_OAUTH` (External OAuth, custom), `AGENTS_JIRA_EAI` (egress to `api.atlassian.com`) |
| State table | `AGENTS_JIRA_APP_DB.STATE.JIRA_STATE` |
| Worker | `agents-embed-jira` (`EDGE_WORKER_NAME`) |
| Forge app | `apps/jira/forge/manifest.template.yml`, rendered by `deploy-forge.sh` |

## 4. Install (Path A)

Decide the edge URL first: `https://agents-embed-jira.<your-subdomain>.workers.dev`, or your own domain. Set it as
`JIRA_EDGE_URL`. The Forge manifest, the issuer and the integration all use it.

1. **Env.** `cp apps/jira/.env.example apps/jira/.env`, fill the required keys, then `bash apps/jira/scripts/sync-env.sh` to copy
   any `JIRA_*` keys from the repo-root `.env` (it never prints values). `bash apps/jira/scripts/validate-env.sh`.
2. **Snowflake bootstrap.** As ACCOUNTADMIN, run `apps/jira/scripts/bootstrap-snowflake.sql`. It is idempotent: database, image
   repo, pool, network rules, EAI, secret objects, the state table, both roles and both service users. Then
   `bash apps/jira/scripts/grant-agent.sh` shows, and `--apply` runs, the agent grants: usage on `DEFAULT_AGENT_FQN`, its schema and
   database, and `JIRA_QUERY_WAREHOUSE` to `AGENTS_JIRA_USER`. The objects the agent's tools use (semantic views, search
   services) still need their own grants. Re-installing after a teardown: `bash scripts/role-grants.sh replay --host jira`
   restores everything the teardown saved instead (section 12).
3. **Forge app id.** `forge register` once (you accept the Atlassian Developer Terms here). Put the full ARI it prints in
   `JIRA_FORGE_APP_ARI` (`ari:cloud:ecosystem::app/<uuid>`; a bare UUID never matches the token audience).
4. **Edge secrets and the issuer key.** `bash apps/jira/scripts/set-edge-secrets.sh --generate-only` writes `EDGE_SESSION_SECRET`,
   `JIRA_SHARED_SECRET` and, in `external-oauth`, an RSA-2048 issuer key (`JIRA_OAUTH_PRIVATE_KEY`, `JIRA_OAUTH_KEY_ID`) to `.env`.
5. **External OAuth** (`external-oauth` only). `bash apps/jira/scripts/create-oauth-integration.sh` shows the SQL; add `--apply` to
   create `JIRA_EDGE_OAUTH`: issuer = the edge, the issuer's public key, `sub` to `LOGIN_NAME`, audience = your account URL,
   allowed roles `AGENTS_JIRA_USER` only, any-role mode disabled.
6. **Container.** `bash apps/jira/scripts/fill-secrets.sh --apply`, then `bash apps/jira/scripts/deploy-spcs.sh --create`. Its
   validation only warns about `SPCS_BASE`, `SPCS_PAT` and `ALLOWED_ORIGIN` here (later steps set them). Once the service is
   READY it prints the ingress URL and saves it as `SPCS_BASE` (an older value from a dropped service is replaced), and it
   skips its smoke test until the edge exists.
7. **Ingress PAT.** `bash apps/jira/scripts/set-svc-network-policy.sh --nat-cidr <pool NAT /24> --apply` (Cloudflare egress plus the
   pool NAT, as `AGENTS_JIRA_INGRESS_POLICY` on `AGENTS_JIRA_SVC`; finding the NAT range: [spcs-nat.md](../spcs-nat.md)), then
   `bash apps/jira/scripts/mint-svc-pat.sh --apply` (`ROLE_RESTRICTION = AGENTS_JIRA_USER`, saved as `SPCS_PAT`). On a re-install
   `SPCS_PAT` is still in `.env` from the dropped user: pass `--replace`.
8. **Edge.** `bash apps/jira/scripts/deploy-edge.sh --create`, then `bash apps/jira/scripts/set-edge-secrets.sh`. Self-hosted:
   [`jira-deploy-edge-node`](../../skills/jira-deploy-edge-node/SKILL.md).
9. **Forge app.** Set `JIRA_SITE_URL` and `JIRA_ALLOWED_SITES` (the hosts the script may install on), then
   `bash apps/jira/scripts/deploy-forge.sh --deploy --install --update-env`. It builds the SPA against `JIRA_EDGE_URL`, renders
   `forge/manifest.yml` (gitignored), runs `forge lint`, deploys to `FORGE_ENVIRONMENT` and installs on the site, accepting the
   manifest's scopes. It then reads the installation id from `forge install list` and, with `--update-env`, adds it to
   `JIRA_ALLOWED_INSTALLATIONS` (without the flag it prints the value to set). A re-install gets a new id: add
   `--prune-installations` to drop the ids `forge install list` no longer shows (it warns about them otherwise).
10. **Lock the edge to your installation.** Put the Custom UI's origin in `ALLOWED_ORIGIN`:
    `node apps/jira/e2e/find-customui-origin.mjs --site <site>.atlassian.net` opens an issue's **Snowflake Agent** panel with a
    saved session (`bash apps/jira/e2e/save-session.sh` first) and prints the `https://<hash>.cdn.prod.atlassian-dev.net` origin;
    or read the iframe's origin from the browser's network tab. **Each installation has its own origin**: installing on a second
    site, or re-installing, adds an id and an origin, comma-separated. For a `development` deploy also set
    `JIRA_FORGE_ENVIRONMENTS=DEVELOPMENT`. Re-run `set-edge-secrets.sh` and `fill-secrets.sh --apply --restart`.
11. **Agent per project.** In each project, **Project settings**, **Snowflake Agents**: choose the agent and, if you want,
    write-back kinds (section 9). Without it, the chat uses `DEFAULT_AGENT_FQN`.
12. **Verify** (section 10).

## 5. Updates

| Change | Run |
|---|---|
| Server code | `deploy-spcs.sh` (rolls onto the new image digest) |
| Edge code | `deploy-edge.sh` |
| SPA or manifest | `deploy-forge.sh --deploy`; `--install --upgrade` after a scope change (users see a consent prompt) |
| An edge secret or variable | Edit `.env`, `set-edge-secrets.sh` |
| A container secret | Edit `.env`, `fill-secrets.sh --apply --restart` |
| The edge URL | Every step that uses it: integration (`create-oauth-integration.sh --update --apply`), edge, Forge app |

`JIRA_AUTH_MODE`, `JIRA_BOT_TRIGGER`, `JIRA_BOT_WRITEBACK_KINDS` and the `JIRA_PORTAL_*` settings live in the service spec:
`deploy-spcs.sh` (`--no-build` to keep the image) re-applies them from `.env` on every roll.

Switching the auth mode: set `JIRA_AUTH_MODE` in `.env`, then `fill-secrets.sh --apply`, `deploy-spcs.sh --no-build` and `set-edge-secrets.sh`. Both
the edge and the container must agree; sessions minted under the old mode are refused, and users sign in again silently.

## 6. Per-environment checklist

| Item | Development | Production |
|---|---|---|
| `FORGE_ENVIRONMENT` and `JIRA_FORGE_ENVIRONMENTS` | `development`, `DEVELOPMENT` | `production`, `PRODUCTION` |
| Jira site | A developer or sandbox site | Your site |
| `JIRA_STATE_TABLE` | Optional (`JIRA_SINGLE_REPLICA=1` for one replica) | Required |
| `JIRA_ALLOW_TEST_FIT_ISSUER`, `JIRA_ALLOW_TEST_JIRA_API`, `JIRA_ALLOW_LOCALHOST_ORIGIN` | Local e2e only | Never (refused when `NODE_ENV=production`) |

## 7. Auth modes

| Mode | Cortex runs as | Needs |
|---|---|---|
| `external-oauth` (default) | Each user, by email (or `JIRA_USER_MAP`) | `JIRA_OAUTH_*` issuer key on the edge, `JIRA_EDGE_OAUTH` |
| `keypair-service` | `SNOWFLAKE_USER` (shared) | `JIRA_ALLOW_KEYPAIR=1`, `SNOWFLAKE_PRIVATE_KEY` |
| `pat` | The PAT owner (shared) | `SNOWFLAKE_PAT` |
| `local-pat` | The PAT owner | Loopback dev only |

Every mode needs a Forge Invocation Token from an installation in `JIRA_ALLOWED_INSTALLATIONS`, the Custom UI origin in
`ALLOWED_ORIGIN`, and `JIRA_SHARED_SECRET` (32+ characters) on both the edge and the container. Service modes share one Snowflake
identity and history; Snowflake grants, not Jira permissions, decide what the agent can read.

> **Service modes: anyone who can reach the edge with a valid session uses the service identity.** Every Jira user of an allowed
> installation (and, through the comment bot, every licensed commenter) runs as that one Snowflake user. Grant its role only what
> every one of them may see, mint the PAT with `ROLE_RESTRICTION`, and put the edge behind Cloudflare Access or an IP allowlist where
> your topology allows. JSM portal customers never get this identity: the portal module always gets the restricted portal identity
> (or a 409 when the portal is off), and customers' comments never drive the bot.

Users with a hidden email see *Your Jira email is hidden or not linked to a Snowflake user*. Either they make it visible, or you
add `{"<accountId>":"<LOGIN_NAME>"}` to `JIRA_USER_MAP` and re-run `set-edge-secrets.sh`.

## 8. Network modes

`NETWORK_MODE=public` (default), `hybrid` or `privatelink` select the edge deploy (`deploy-edge.sh --hybrid|--privatelink`). Forge
(Atlassian's servers) and users' browsers both call the edge, so the edge itself stays public; only the edge to ingress hop can be
private. See [jira-private-connectivity.md](jira-private-connectivity.md).

## 9. Write-back and admin ceiling

Write-back is default-deny at three levels:

1. **Admin ceiling** (container): `JIRA_ALLOW_WRITEBACK=true` and `JIRA_WRITEBACK_KINDS` (default all of `addComment`,
   `updateFields`, `createIssue`, `linkIssues`, `transitionIssue`, `openIssue`, `searchJql`). Published on `/api/config`.
2. **Project settings** (project admins, in the app's project settings page): which of the five changing kinds this project allows.
   Nothing saved means none. `openIssue` and `searchJql` only navigate and need only the ceiling.
3. **Jira permissions**: actions run as the person chatting, through Forge `requestJira`.

The agent sees a `[Jira actions]` hint listing the allowed kinds. Navigation (`openIssue`, `searchJql`) runs once by itself; every
write (`addComment`, `updateFields`, `createIssue`, `linkIssues`, `transitionIssue`) shows a chip and waits for the user's
**Confirm** click, and the chip then shows the result. Bot write-back is separate (section 13).

![A project's Snowflake Agents settings page: agent, write-back and the allowed kinds](images/jira-project-settings.png)

![The agent's addComment action applied from the issue panel](images/jira-writeback-applied.png)

## 10. Verify

1. `bash apps/jira/scripts/smoke-test.sh`: `/healthz`, 401 and 403 gating on `/session/forge` and
   `/api/jira/events`, the JWKS (`external-oauth`), CORS for `ALLOWED_ORIGIN`, `/api/config` through to the container (in
   `external-oauth`, the container's own 401), and the service READY (with `snow` installed, through `CONN`, else
   `SNOWFLAKE_CONNECTION` from `.env`). It waits up to `SMOKE_WAIT_S` seconds (default 120) for a fresh edge.
2. `bash apps/jira/scripts/validate-env.sh --live [-c <conn>]`: Worker secret names, drift between `.env` and the edge, (with
   `JIRA_API_KEY`) that the site belongs to your org, and in Snowflake (read-only) the account, `AGENTS_JIRA_USER`'s usage on
   `DEFAULT_AGENT_FQN` and the endpoint role, no grant on any secret, and the network policy of `AGENTS_JIRA_SVC` (and, with the
   portal on, the same for `AGENTS_JIRA_PORTAL` and its user). In `external-oauth` a sessionless `/api/config` 401 with a JSON
   `"error"` body is the container answering and passes; a 401 with `"responseType":"ERROR_UNAUTHORIZED"` is the ingress refusing
   the PAT.
3. In Jira: open an issue, **Snowflake Agent** panel, ask a question; the answer streams, and the agent knows the issue.
4. Comment `/snowflake what is this issue about?`; within a minute the app replies and mentions you.
5. Optional: add the **Snowflake Agent** gadget to a dashboard, set its JQL, and ask about those issues.

![The Snowflake Agent dashboard gadget answering about the issues its JQL selects](images/jira-gadget.png)

## 11. Operations

- **Rotate the issuer key** (two steps, no downtime): `set-edge-secrets.sh --rotate-key` (the old key moves to
  `JIRA_OAUTH_PREVIOUS_*`), `create-oauth-integration.sh --update --apply` (Snowflake trusts both), `set-edge-secrets.sh`. After
  10 minutes, `set-edge-secrets.sh --drop-previous-key` and `create-oauth-integration.sh --update --apply` (which unsets the second
  key), then delete the two `JIRA_OAUTH_PREVIOUS_*` Worker secrets with the `wrangler secret delete` commands the script prints.
- **Rotate the ingress PAT**: `mint-svc-pat.sh --apply --replace`, then `set-edge-secrets.sh`.
- **Rotate `EDGE_SESSION_SECRET` or `JIRA_SHARED_SECRET`**: clear it in `.env`, `set-edge-secrets.sh --generate-only`,
  `set-edge-secrets.sh` and (shared secret) `fill-secrets.sh --apply --restart`. Sessions re-mint silently.
- **Logs**: `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA', 0, 'agents-jira-app', 200)`;
  `npx wrangler tail agents-embed-jira`; `forge logs -e <env>`.

## 12. Tear down

`bash apps/jira/scripts/teardown.sh plan` lists everything; `teardown.sh down --yes` removes, in order: the e2e projects
(`SFAGT*`/`SFJSM*` only, to the Jira trash), the Forge installation, the Worker and the Snowflake objects, then verifies. `--keep-*`
flags skip a layer. It never touches any other Jira project. To remove the Forge app registration itself, delete it in the
developer console (<https://developer.atlassian.com/console/myapps/>).

- **Grants.** Before it drops `AGENTS_JIRA_USER` and `AGENTS_JIRA_PORTAL`, the script saves their grants (agent, data, warehouse,
  grantees; no secrets, nothing in `AGENTS_JIRA_APP_DB`) to `apps/jira/.teardown/<ROLE>.sql`. By hand, or before a manual drop:
  `bash scripts/role-grants.sh save --host jira --exclude-db AGENTS_JIRA_APP_DB` (add `--role AGENTS_JIRA_PORTAL` for the portal
  role). After the re-install (section 4 step 2): `bash scripts/role-grants.sh replay --host jira`, and again with `--role
  AGENTS_JIRA_PORTAL`. Replay names objects that no longer exist and runs the rest.
- **Network policies.** `AGENTS_JIRA_INGRESS_POLICY` and `AGENTS_JIRA_PORTAL_POLICY` stay unless you pass
  `--drop-ingress-policy`. With it, the script first unsets the policy from any `AGENTS_JIRA_*` user that still carries it (the
  e2e users), never from another user and never when that user's own policy is a different one (such as
  `AGENTS_JIRA_E2E_POLICY`); it reports those and leaves the policy. A greenfield run:
  `teardown.sh down --yes --keep-projects --drop-ingress-policy`.
- **Forge.** The script turns the Forge CLI's usage analytics off first (otherwise `forge install list` waits for an answer and
  fails). When the list still fails, the installation shows as `unknown`, `plan --verify` fails and `down` skips the uninstall as
  a failed step; fix the Forge login and re-run.

## 13. Comment bot and JSM portal

**Comment bot.** Licensed Jira users can ask: `@Snowflake Agent ...` or a comment starting with `JIRA_BOT_TRIGGER` (default
`/snowflake`). The edge forwards only those comments, checks the author with Jira, drops any author who is not a Jira user
(`accountType` `customer` or `app`), and (in `external-oauth`) signs in as that author. The app replies in a comment that mentions
them, with tables, sources and up to three chart PNG attachments. The reply keeps the question's audience: it copies the comment's
role or group restriction, and on a JSM request the bot answers only an **internal note**, replying as an internal note (a public
`/snowflake` comment on a request gets a short internal reply asking for an internal note). One thread per issue
and person continues across comments. `JIRA_BOT_WRITEBACK_KINDS` (default empty) lets the bot act on an answer; each action also
needs the ceiling, the project's settings and the commenter's own Jira permission.

![The app's comment reply with a sales table, under the /snowflake question](images/jira-bot-reply.png)

Jira often hides the commenter's email from the app even when the panel can read it (the panel uses the user's own token). If the
bot answers that your email is hidden, add the commenter to `JIRA_USER_MAP` ([J19](jira-troubleshooting.md#j19)).

**JSM customer portal** (optional, needs JSM on the site):

1. In `.env`: `JIRA_PORTAL_AUTH_MODE=keypair-service`, `JIRA_PORTAL_AGENT_FQN` (an agent safe for customers), and the portal
   user's key (`JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE`, an unencrypted PKCS#8 key).
2. `bash apps/jira/scripts/grant-agent.sh --portal --register-key --apply`: it sets the key's public half as `RSA_PUBLIC_KEY` on
   `AGENTS_JIRA_PORTAL_SVC` (it refuses when another key is set; a re-install creates the user again, so run it again), and
   `AGENTS_JIRA_PORTAL` gets usage on that agent, its schema and database, and `JIRA_QUERY_WAREHOUSE` (`--warehouse` for
   another). Grant the agent's tool objects to it by hand, and nothing else; after a re-install, `bash scripts/role-grants.sh
   replay --host jira --role AGENTS_JIRA_PORTAL` restores them instead.
3. `bash apps/jira/scripts/set-svc-network-policy.sh --portal --nat-cidr <pool NAT /24> --apply`: `AGENTS_JIRA_PORTAL_POLICY`, the
   SPCS NAT range only, on `AGENTS_JIRA_PORTAL_SVC` ([spcs-nat.md](../spcs-nat.md)). Dropping the user drops the attachment, so a
   re-install needs this step again, or the portal fails with `IP ... is not allowed`.
4. `fill-secrets.sh --apply`, `deploy-spcs.sh --no-build` (the portal settings are spec env) and `set-edge-secrets.sh`. Install the
   Forge app on the JSM site if it is another site (`deploy-forge.sh --install --site <host> --update-env`), and add its origin
   (step 10). The **Ask the Snowflake Agent** panel appears on request pages.

Customers run as that one identity, see only the threads they started, and may only comment on their own request.

![The Ask the Snowflake Agent panel on a JSM customer portal request](images/jira-portal.png)

## Appendix A. Security model

See [jira-architecture.md section 9](jira-architecture.md#9-credential-custody) and
[authentication-patterns.md](../authentication-patterns.md#jira). In short: the browser holds only a sealed edge session; the edge
verifies every Forge Invocation Token (app ARI, installation, environment, expiry, replay) and is the only holder of the issuer key
and the ingress PAT; the container trusts forwarded identity only with `JIRA_SHARED_SECRET`.

## Appendix B. e2e and live integration tests

PR CI runs, with no secrets: unit tests, the SPA against a fake Forge bridge (`harness`), and the real Node edge with a loopback
token issuer in front of a stub SPCS (`edge-local`): `npm run build:jira:harness && npm run e2e:jira:pr`.

Live tests run only on request (`e2e-jira-live.yml` in the maintainers' internal repo, or locally after you say go), against throwaway projects:

1. **Accounts.** Use a sandbox site (section 1) for `JIRA_E2E_SITE`; its host must contain `sandbox`, and the specs and teardown
   refuse any other. If the sandbox has no JSM, set `JIRA_E2E_JSM_SITE` to the site that has it: the JSM specs and teardown touch
   only `SFJSM*` projects there.
2. **Keys.** `cp apps/jira/.env.test.example apps/jira/.env.test`, or `sync-env.sh` from the root `.env`.
3. **REST tier** (no Snowflake): `npx playwright test --config apps/jira/e2e/playwright.config.ts --project=live-rest`. It creates
   `SFAGT<run>` projects, exercises the bot's Jira client and ADF renderer for real, and deletes them.
4. **UI and bot tiers** (need the install from section 4 on the e2e site): `bash apps/jira/e2e/save-session.sh` (a headed sign-in;
   you complete any 2FA), then `--project=live-ui --project=live-bot`.
5. **Clean up**: `teardown.sh plan`, then `down --yes --keep-forge --keep-worker --keep-snowflake` to empty the trash of e2e projects
   only.

Every live spec refuses any project key outside its prefix and refuses `SAM1` and `SMS` by name.

## Appendix C. Environment reference

[`apps/jira/.env.example`](../../apps/jira/.env.example) documents every key; [`.env.test.example`](../../apps/jira/.env.test.example)
the e2e keys. Code-side defaults: `packages/jira-edge/src/env.ts` and `forge-fit.ts` (edge), `packages/jira-server/src/config.ts`
(container).
