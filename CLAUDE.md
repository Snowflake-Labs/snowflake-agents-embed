# snowflake-agents-embed

Snowflake Cortex agent chat embedded in Microsoft Teams, Tableau, Power BI, Sigma Computing, Salesforce, Slack, ServiceNow, Jira, SAP and any web page (Web SDK). npm workspaces
monorepo. Power BI is a custom visual; Sigma is a plugin; Salesforce is an LWC framing a Visualforce page; Slack is a Slack app with a web SPA; ServiceNow is a scoped-app bridge page framing an edge-served SPA; Jira is a Forge
app (Custom UI plus a comment bot). The Web SDK is a published npm client that frames an edge-served `/embed/` page.

## Layout

| Path | Purpose |
|---|---|
| `apps/teams/` | Teams bot/tab deployment, Streamlit setup wizard, native-app `setup.sql`, SPCS service specs, scripts |
| `packages/server/` | SPCS backend (Hono): Bot Framework webhook, SSE relay, token exchange |
| `packages/tab/` | Teams tab SPA; Entra SSO |
| `packages/teams-edge/` | Edge: tab static assets, `/api/*` proxy, `/token/exchange`, `/token/link`. Host-neutral core in `src/core/`; Cloudflare adapter in `src/workers/`; self-hosted Node adapter in `src/node/` (SQLite bot-link store, `apps/teams/edge.Dockerfile`, `npm start`) |
| `packages/chat-core/` | Shared React chat UI (AppShell, hooks, SSE client). Source-only, imported uncompiled |
| `packages/cortex-server/` | Host-neutral Snowflake/Cortex server integration. Source-only, run via `tsx` |
| `packages/teams-manifest/` | Teams app manifest generator + icons |
| `apps/tableau/` | Tableau scripts, SPCS spec, Playwright e2e |
| `packages/tableau/`, `tableau-server/`, `tableau-edge/`, `edge-core/` | Tableau extension SPA, SPCS backend (OAuth broker), Worker/Node edge, host-neutral edge core |
| `packages/powerbi/`, `powerbi-server/`, `powerbi-edge/`, `apps/powerbi/` | Power BI custom visual (Vite + `scripts/package-pbiviz.mjs`), SPCS backend, Worker/Node edge with Entra-SSO/gateway/shared-secret auth, Playwright e2e. See `docs/powerbi/powerbi-install.md` |
| `packages/sigma/`, `sigma-server/`, `sigma-edge/`, `apps/sigma/` | Sigma plugin SPA (Vite; element data context, control write-back, OAuth popup), SPCS backend (OAuth broker), Worker/Node edge, Playwright e2e. See `docs/sigma/sigma-install.md` |
| `packages/salesforce/`, `salesforce-server/`, `salesforce-edge/`, `apps/salesforce/` | Salesforce SPA (Vite, static resource `snowflake_agents_ui`), SPCS backend, Worker/Node edge (no pages; `/session/jwt`, `/session/service`), SFDX project (LWC, Apex, Visualforce), scripts. See `docs/salesforce/salesforce-install.md` |
| `packages/slack/`, `slack-server/`, `slack-edge/`, `apps/slack/` | Slack web SPA, SPCS backend (Events API, slash command, App Home, Socket Mode for dev), Worker/Node edge (Slack signature gate, Sign in with Slack account linking, KV/SQLite link store), manifest template and scripts. See `docs/slack/slack-install.md` |
| `packages/jira/`, `jira-server/`, `jira-edge/`, `apps/jira/` | Jira Forge Custom UI SPA (issue panel, global/project page, dashboard gadget, JSM portal, project settings page), SPCS backend (comment bot, Markdown to ADF, JSM portal guard), Worker/Node edge (Forge Invocation Token verification, External OAuth issuer, `/session/forge`, `/api/jira/events`, `/.well-known/jwks.json`), Forge manifest template and scripts. See `docs/jira/jira-install.md` |
| `packages/web-sdk/`, `web-sdk-server/`, `web-sdk-edge/`, `web-sdk-client/`, `apps/web-sdk/` | Web SDK embed SPA (served at `/embed/`), SPCS backend, Worker/Node edge (`/embed/*`, `/sdk.js`, `/session/{jwt,oidc,service}`), published client `@snowflake-agents/web-sdk` (`mount`, element, React; no runtime deps, no workspace imports), scripts and e2e. See `docs/web-sdk/web-sdk-install.md` and `docs/web-sdk/sdk-api.md` |
| `packages/servicenow/`, `servicenow-server/`, `servicenow-edge/`, `apps/servicenow/` | ServiceNow embed SPA (served at `/embed/`), SPCS backend (OAuth broker), Worker/Node edge (`/embed/*`, `/session/{jwt,oauth,service,info}`, `/oauth/*`), Fluent scoped app `apps/servicenow/sn-app` (bridge UI page, portal widget, Scripted REST, JWT signing, write-back, ATF), scripts and e2e. See `docs/servicenow/servicenow-install.md` |
| `packages/sap/`, `sap-server/`, `sap-edge/`, `apps/sap/` | SAP Fiori embed SPA (served at `/embed/`), SPCS backend, Worker/Node edge (`/embed/*`, `/session/{jwt,service,info}`, `/.well-known/jwks.json`; verifies the ABAP-signed JWT and is the External OAuth issuer), ABAP package and ICF service (`apps/sap/abap/src`), UI5 shell plugin and object page section (`apps/sap/abap/ui5/webapp`), scripts and e2e. See `docs/sap/sap-install.md` |

Each package has its own `tsconfig.json` and vitest suite. No root tsconfig.

## Commands (repo root)

```
npm run dev:server / dev:tab
npm run build          # server + tab
npm test               # vitest in every workspace
npm run typecheck
npm run lint           # eslint 9 flat config (eslint.config.mjs)
```

Scope with `-w packages/<name>`.

## Architecture notes

- **Edge**: `packages/teams-edge/src/core/api-proxy.ts` proxies `/api/*` to SPCS and attaches the
  service `SPCS_PAT`. It requires an allowed `Origin` and a valid `X-Edge-Session` (encrypted JWE minted by
  `/token/exchange`, secret `EDGE_SESSION_SECRET`) before attaching the PAT. The bot path requires a
  Bearer JWT, which the container's BotFrameworkAdapter fully verifies (privatelink also verifies it at
  the edge). The Worker entry is `src/workers/index.ts`; wrangler `env.privatelink` reaches the private
  ingress through the `SPCS_VPC` Workers VPC binding and fails closed if the binding is missing.
- **Credential custody**: the browser never holds the service PAT or the user's
  Snowflake OAuth token (it holds only an encrypted edge session). Exception: in Salesforce and ServiceNow
  `external-oauth` the host-signed JWT passes through browser JS and is itself an External OAuth token, so keep
  its TTL short. Per-user network policies must stay restricted, and the service PAT must be minted with
  `ROLE_RESTRICTION`. End-user roles (`AGENTS_*_USER`) get no READ on secrets.
- **Identity**: External OAuth maps the Entra `upn` claim only to `login_name`.
- **Auth modes**: server `AUTH_MODE=local-pat|local-oauth|production` (Entra SSO, JWT, OBO, Snowflake token).
- **Source-only shared packages**: no build step. The Dockerfile must `COPY` each shared package's
  `src/` and `package.json` into the runner stage; a missing COPY only fails at container start, so
  CI builds the image. The image runs as `node`, not root.
- **Host seams**: hosts hold only host glue on top of chat-core, cortex-server and edge-core; see
  `docs/adding-a-host.md`. `npm run check:seams` (`scripts/check-host-seams.mjs` plus
  `check-docker-copy.py`) fails on a deep or relative import into a shared package, a non-public
  chat-core import, a host name in shared code (outside its allowlist), or a host over its LOC budget.
- **Agent FQNs** are validated per segment and URL-encoded (`cortex-server/src/snowflake/agent-ref.ts`).

## CI

GitHub Actions is not enabled on the Snowflake-Solutions or Snowflake-Labs repos, so these workflows are internal only and
`scripts/publish-labs.sh` leaves `.github/workflows/` out of Labs releases. Run the same checks locally before a PR: `npm run check:pr`
(`scripts/check-pr.sh`: typecheck, lint, `npm test`, `check:seams`, `scripts/lib/tests/dry-run.sh`, every `apps/*/scripts/tests/dry-run.sh` and every `e2e:<host>:pr`,
which builds its harness first; `--keep-going`, `--only <host>`). `check:seams` includes `check-placeholder-hosts.sh` and
`check-secret-grants.sh` (no READ on a secret for an end-user role).

`.github/workflows/ci-teams.yml` (typecheck, build, test, edge Worker dry-run bundle, lint, docker build, edge image build and scan,
native-app bundle), `ci-shared.yml` (chat-core, cortex-server in isolation; `host-seams` runs
`scripts/check-host-seams.mjs`), `ci-tableau.yml`, `ci-powerbi.yml`, `ci-sigma.yml`, `ci-salesforce.yml`, `ci-slack.yml`, `ci-servicenow.yml`, `ci-jira.yml` and `ci-sap.yml` (per-host build, test,
packaging; ServiceNow also runs `now-sdk build --frozenKeys`; SAP also runs abaplint on `apps/sap/abap`; Sigma also runs the harness/local-edge e2e and `apps/sigma/scripts/tests/dry-run.sh`).
`repo-hygiene.yml` runs `scripts/check-placeholder-hosts.sh` on every change: tracked files may name only placeholder `workers.dev` and
`cloudflareaccess.com` hosts; keep real ones in untracked files (`.env`, `wrangler.local.jsonc`).

## Publishing

Snowflake-Labs gets one squashed commit per release on top of its `main`, never the working history:
`scripts/publish-labs.sh -m "..."` builds it from `main^{tree}` minus the internal-only paths in its `LABS_EXCLUDE`
(`.github/workflows/`), scans it (gitleaks with `.gitleaks.toml`, `check-placeholder-hosts.sh`) and prints the commit. Check new
screenshots for names, emails and real hosts first. An org ruleset blocks direct pushes to Labs `main`: push the commit to a
`release/<date>` branch, open a PR, wait for the "AI Code Review: security-bot" check and one approval, then squash-merge.

The npm package `@snowflake-agents/web-sdk` (`packages/web-sdk-client`) is published by hand: bump `version` and `CHANGELOG.md`,
run `npm run typecheck`, `npm test`, `npm run size`, `npx publint --strict` and `npx @arethetypeswrong/cli --pack .` in the
package, then `npm publish --access public --provenance=false --auth-type=web` from a terminal (passkey 2FA). Tag the merged Labs
commit `web-sdk-v<version>`; never push a tag on working history to `labs`.

## Env setup

Copy `apps/teams/.env.example` to `apps/teams/.env` (untracked). Servers and scripts read only that file.
Each app tracks two templates only: `.env.example` (the Path A install keys, plus commented Local development and
Self-hosted Node edge sections at the end) and `.env.test.example` (e2e keys). `npm run check:seams` enforces this.
`set-edge-secrets.sh` generates `EDGE_SESSION_SECRET` and `BOT_LINK_SECRET` if absent.
`NETWORK_MODE` (`public` default, `hybrid`, `privatelink`) selects the container host mode and the
Worker env.

## Scripts (`apps/teams/scripts/`)

All read only `apps/teams/.env`. They fail loudly and never modify an existing resource without an explicit flag.
Every host's scripts share `scripts/lib/` (`env.sh` envval, `log.sh` step/info/warn/die, `snow.sh`, `preflight.sh`, `guard.sh`;
`env-write.sh` env_set is the only `.env` writer; `pat.sh` and `svc-policy.sh` are the bodies of every `mint-svc-pat.sh` and
`set-svc-network-policy.sh`; `policy-detach.sh` for teardowns; `role-grants.sh`, CLI `scripts/role-grants.sh save|replay --host <h>`;
`live-checks.sh` for `validate-env.sh --live`). `snow_sql` uses the `.env`'s `SNOWFLAKE_CONNECTION` when no `-c` is given; never call
`snow sql` directly. Pool NAT and 390422: `docs/spcs-nat.md`. Lib tests: `scripts/lib/tests/dry-run.sh`.
`scripts/check-docker-copy.py` (CI) fails if a host image copies a workspace it does not use or drops `USER node`.

- `validate-env.sh [--live]` read-only `.env` check; `deploy-spcs.sh` runs it first (`--skip-validate` to bypass).
- `deploy-spcs.sh [--no-build] [-c <conn>]` builds, pushes and rolls the existing service onto the new image digest (needs Docker); runs `smoke-test.sh` at the end.
- `set-edge-secrets.sh` / `deploy-tab.sh` die if the Worker is missing unless `--create`; `pages.dev` hosts are rejected.
- `fill-dev-secrets.sh` applies secrets by default (mktemp + trap rm) without echoing them; `rotate-entra-secret.sh --obo|--bot` rotates Entra secrets.
- `smoke-test.sh` read-only post-deploy check (edge 400/401/200, service READY, CORS, Entra URI, manifest host).

## Security notes

- Server refuses `local-pat`/`local-oauth` when `NODE_ENV=production` or the bind host is not loopback, unless `ALLOW_INSECURE_AUTH_MODE=1` (CI smoke test only).
- Edge canonicalizes the path then 404s the `/api/token` prefix; bodies are size-capped; `ALLOWED_ORIGIN` must be a bare https origin.
- `edge-session.ts` and `bot-link.ts` derive keys with HKDF. Bot-link still dual-reads SHA-256 records until 2027-01-10, then re-seals.
- `requireBotVerify` is on in every topology (public Worker, VPC, Node).
- Service modes (`pat`, `keypair-service`, `shared-secret`): the Origin checks at `/session/service` are not access control; anyone who can
  reach the edge uses the service identity, and thread history is shared. Docs tell admins to put the edge behind Cloudflare Access or an IP allowlist.
- Write-back (chat-core `ActionChip`): auto-run only in an answer streamed live this session, at most 3 per answer; history, forks and
  reasoning text never auto-run. `openUrl` always needs a click; Salesforce, Jira, ServiceNow and SAP writes wait for Confirm. The edge CSP sets `img-src 'self' data: blob:`
  and the sanitizer renders remote images as links.
- OAuth broker (`snowflake-oauth` for Tableau, Sigma, ServiceNow): the callback page posts a one-time 120 s code to `window.opener`
  (`/oauth/complete.js`), and `/oauth/poll` needs `sid` plus that code, so a phished `/oauth/start` link cannot complete someone else's sign-in.
- The Tableau, Power BI, Slack, ServiceNow, Jira and SAP edges have no Bot Framework path; Slack verifies the request signing secret at both the edge and the server, and Jira's comment events are authenticated by the Forge Invocation Token at the edge and `JIRA_SHARED_SECRET` at the server.

## Deploy skills

Prefer the project skills over ad hoc scripts: `teams-deploy` (Path B and Path A install and troubleshooting)
and `teams-deploy-edge-node` (self-hosted Node edge).

## Tableau

See `docs/tableau/tableau-install.md` and `docs/tableau/tableau-troubleshooting.md`. Auth: `TABLEAU_AUTH_MODE=snowflake-oauth|external-oauth|keypair-service|local-pat|pat`;
the origin allowlist is `ALLOWED_ORIGIN` only. Write-back is default-deny (admin ceiling ∩ author settings),
auto-runs once in a live answer (history needs a click). Scripts read only `apps/tableau/.env`; live deploy/e2e touch shared Snowflake and Tableau,
so ask first. Sample workbook: `examples/superstore-360/tableau/superstore-snowflake-agents/superstore-snowflake-agents.twb`
(placeholder server `account.snowflakecomputing.com` and edge `https://your-edge.example.com`; restore both before committing).
`make-workbook.sh --account-url … --edge-url …` writes a gitignored `*.local.twb` working copy. Skills: `tableau-deploy`, `tableau-deploy-edge-node`, `tableau-probe-agent-run`, `tableau-test-spcs-pat`.

## Power BI

See `docs/powerbi/powerbi-install.md` and `docs/powerbi/powerbi-troubleshooting.md`. A custom visual (`.pbiviz`) runs in a sandboxed iframe with
`Origin: null`. Auth: visual mode `entra-sso|gateway|shared-secret` (server `POWERBI_AUTH_MODE`); `shared-secret` stamps a secret into the bundle and
needs `ALLOW_POWERBI_SHARED_SECRET_BUILD=1` (trusted tenants only). Scripts read only `apps/powerbi/.env`; live deploy/e2e touch shared Snowflake and
Fabric tenants, so ask first. Embedded, mobile and the live Fabric smoke test are not tested or supported. Skills: `powerbi-deploy`, `powerbi-deploy-edge-node`.

## Sigma

See `docs/sigma/sigma-install.md` and `docs/sigma/sigma-troubleshooting.md`. A custom plugin runs in a Sigma iframe and gets no identity token, so
`CurrentUserEmail()` is a hint only. Auth: `SIGMA_AUTH_MODE=snowflake-oauth|external-oauth|keypair-service|pat|local-pat` (default `snowflake-oauth`,
popup sign-in; service modes use an origin-bound `/session/service` session and `SIGMA_SHARED_SECRET`). The edge session issuer is `agents-embed-sigma-edge`
and the edge sends CSP `frame-ancestors` for Sigma (`SIGMA_FRAME_ANCESTORS` overrides). Write-back is default-deny (admin ceiling ∩ author settings) and
auto-runs once. Scripts read only `apps/sigma/.env`; live deploy/e2e touch shared Snowflake, Cloudflare and Sigma, so ask first. The user does every Sigma
manual step (plugin registration, workbook, saved session); scripts never modify Sigma. No Native App (Path A only); mobile and Sigma embedding are
not tested or supported. Scripts and e2e entry points: `apps/sigma/README.md`. Skills: `sigma-deploy`, `sigma-deploy-edge-node`, `sigma-teardown`, `sigma-e2e`.
## Salesforce

See `docs/salesforce/salesforce-install.md` and `docs/salesforce/salesforce-troubleshooting.md`. An LWC (`snowflakeAgentChat`) frames a Visualforce page that loads the
SPA from static resource `snowflake_agents_ui`; they talk over an origin-pinned postMessage bridge. Auth: `SALESFORCE_AUTH_MODE=external-oauth|keypair-service|pat|local-pat`
(`external-oauth`: Apex-signed JWT from cert `SnowflakeAgentsCert` to the edge `/session/jwt`; `keypair-service` needs `SALESFORCE_ALLOW_KEYPAIR=1`). The origin allowlist is
`ALLOWED_ORIGIN` (the Visualforce origin). Write-back (`salesforce-action` fence) is default-deny: `SALESFORCE_WRITEBACK_KINDS` ∩ the author's component settings; `navigateToRecord`/`navigateToList` auto-run once, `updateField`, `createTask` and `openUrl` wait for Confirm.
`deploy-sfdc.sh` renders metadata from `.env` into a temp copy; never commit rendered values. Scripts read only `apps/salesforce/.env`; live deploy/e2e touch shared Snowflake,
Cloudflare and a Salesforce org, so ask first. Skills: `salesforce-deploy`, `salesforce-deploy-edge-node`, `salesforce-teardown`.

## Slack

See `docs/slack/slack-install.md`, `docs/slack/slack-architecture.md` and `docs/slack/slack-troubleshooting.md`. Path A only (no Native App). Auth:
`SLACK_AUTH_MODE=snowflake-oauth|external-oauth|pat|keypair-service|local-pat` (`keypair-service` needs `SLACK_ALLOW_KEYPAIR=1`); per-user modes link each
Slack user once (Sign in with Slack, then Snowflake/Entra) and the link is sealed in KV (Worker) or SQLite (Node). The edge needs `SLACK_TEAM_ID` (T…) and
`SLACK_KV_NAMESPACE_ID`; `wrangler.jsonc` keeps `REPLACE_*` placeholders and `deploy-edge.sh` renders a temp config. Edge and server share `SLACK_SHARED_SECRET`
(32+ chars, sent as `X-Agents-Session`). Transport: `SLACK_TRANSPORT=http` (Events API through the edge); `socket` is local dev only (service modes, refused in
production). Write-back (`slack-action` fence) is default-deny: `SLACK_ALLOW_WRITEBACK` and `SLACK_WRITEBACK_KINDS` (postMessage, scheduleMessage, createCanvas,
openUrl) ∩ the channel's `/snowflake writeback` setting (the Home toggle in DMs), auto-runs once; other channels must be on `SLACK_WRITEBACK_CHANNELS`, and only
workspace admins or `SLACK_CHANNEL_ADMINS` change a channel's setting. Dedupe, revocation, threads and settings live in `SLACK_STATE_TABLE`, required in
production unless `SLACK_SINGLE_REPLICA=1`. Scripts read only `apps/slack/.env`; live deploy/e2e touch shared Snowflake, Cloudflare and the Slack workspace,
so ask first. Skills: `slack-deploy`, `slack-deploy-edge-node`, `slack-teardown`.

## ServiceNow

See `docs/servicenow/servicenow-install.md` and `docs/servicenow/servicenow-troubleshooting.md`. Path A only (no Native App). The Fluent scoped app (`apps/servicenow/sn-app`,
placeholder scope `x_sfagents`, rendered to `SERVICENOW_SCOPE` by `deploy-sn.sh` in a temp copy; never commit rendered values) ships the bridge UI page `x_<scope>_chat.do`,
the portal widget `x-sfagents-chat`, Scripted REST `/api/<scope>/agents/{config,context,jwt,action}` and `SnowflakeAgentsService` (GlideRecordSecure). Fluent `.now.ts` files are a
static DSL: no type annotations, loops or helper calls (a helper call compiles to `Symbol(CallExpressionShape)`); keep scripts literal. `now-sdk install` uses OAuth client
credentials (`SN_SDK_*` CI mode); new PDIs block REST basic auth, so no `now-cli` UI component. The app adds a **Snowflake Agents** tab to every SOW record page (a route on the
extension point *SOW - Record tabs left*, `workspace-tab.now.ts`; the bridge reads the record from the Workspace URL) and an Employee Center page `/esc?id=sfagents_chat`;
the bridge frames `<edge>/embed/?inst=<instance origin>` and answers `init`, `getJwt` and `action`. Auth: `SERVICENOW_AUTH_MODE=external-oauth|snowflake-oauth|keypair-service|pat|local-pat`
(`external-oauth`: the scoped app signs an RS256 JWT with `sn_auth.GlideJWTAPI` and a JWT provider from `setup-cert.sh`, verified at `/session/jwt` and by External OAuth;
`keypair-service` needs `SERVICENOW_ALLOW_KEYPAIR=1`). The edge allowlist is `ALLOWED_ORIGIN` (instance origins), enforced by CSP `frame-ancestors` and at every session mint.
Write-back (`servicenow-action` fence) is default-deny in three layers: `SERVICENOW_WRITEBACK_KINDS` ∩ the instance's `x_<scope>.writeback_kinds` (plus `updatable_fields`,
`create_tables`) ∩ the page's URL params; navigation auto-runs once (not `openUrl`), writes and `openUrl` wait for the user's Confirm click, and every write is logged to `x_<scope>_action_log`. The JWT `sub` defaults to `user_name` (`SERVICENOW_USER_CLAIM`; `email` only if users cannot edit it). Scripts read only
`apps/servicenow/.env`; live deploy/e2e touch shared Snowflake, Cloudflare and the ServiceNow instance, so ask first. Skills: `servicenow-deploy`, `servicenow-deploy-edge-node`, `servicenow-teardown`.

## SAP

See `docs/sap/sap-install.md`, `docs/sap/sap-troubleshooting.md` and `docs/sap/sap-versions.md` (coexists with Joule; nothing is hidden). Path A only (no Native App). S/4HANA 2023+ (on-premise or RISE PCE), UI5 1.120 and 1.136; the 1.136 launchpad
is live-tested on a CAL system, 1.120 is documented only. Surfaces built: the Fiori launchpad header plugin (`apps/sap/abap/ui5/webapp`, BSP `ZSFAGENTS_UI`) and the object page section (`section/ChatSection.js`, not live-tested); Work Zone and SAP GUI are not built.
Auth: `SAP_AUTH_MODE=external-oauth|keypair-service|pat|local-pat` (`keypair-service` needs `SAP_ALLOW_KEYPAIR=1`). In `external-oauth` the ICF service `/sap/bc/zsfagents/jwt` signs an RS256 JWT with the PSE `ZSFAGT`
(`SSF_KRN_SIGN`, `PKCS1-V1.5`); the edge verifies it against `SAP_JWT_ISSUERS` (pinned key and `kid`, from `setup-pse.sh`) and `SAP_JWT_AUDIENCE`, maps the user (`SAP_USER_MAP`, else email with `SAP_MAP_EMAIL=1`), signs its own External OAuth token and seals it
in an origin-bound edge session. There is no popup `snowflake-oauth` mode. The ICF service needs `X-SfAgents: 1` and a same-origin request, and the role `ZSFAGENTS_USER`. Write-back (`sap-action` fence) is default-deny in three layers: `SAP_ALLOW_WRITEBACK` and
`SAP_WRITEBACK_KINDS` ∩ table `ZSFAGENTS_CFG` (`WRITEBACK_KINDS`, `UPDATABLE_FIELDS`, `CREATE_OBJECTS`) ∩ the plugin's `allowedKinds`; navigation (`openApp`, `setFilter`) auto-runs once, `openUrl` needs a click, writes (`addNote`, `updateField`, `createDraft`) wait for the user's
Confirm click, run under the user's own SAP authorizations and are logged in `ZSFAGENTS_LOG`. The launchpad plugin is registered by an admin (catalog with a `Shell-plugin` target mapping, role), which needs a customizing transport, so it is a documented manual step, not scripted.
`deploy-abap.sh` writes the local package `$ZSFAGENTS` over ADT from `apps/sap/.env`; abapGit packaging is not provided. The live Playwright project (`--project=live`) uses three service users (agent, no role, unmapped) named in `apps/sap/.env.test`.
Scripts read only `apps/sap/.env`; live deploy/e2e touch shared Snowflake, Cloudflare and the SAP system (which may be shared), so ask first. Skills: `sap-deploy`, `sap-deploy-edge-node`, `sap-teardown`.

## Web SDK

See `docs/web-sdk/web-sdk-install.md`, `docs/web-sdk/sdk-api.md` and `docs/web-sdk/web-sdk-troubleshooting.md`. `@snowflake-agents/web-sdk` frames `<edge>/embed/` and talks to it over an
origin-pinned, nonce-checked postMessage bridge (protocol in `packages/web-sdk-client/src/protocol.ts`; the SPA imports only its `protocol` subpath). Auth: `WEB_SDK_AUTH_MODE=embedder-jwt|oidc|keypair-service|pat|local-pat`
(`embedder-jwt`: the page's `getToken` returns a JWT its backend signs, verified at `/session/jwt` and forwarded to External OAuth; `keypair-service` needs `WEB_SDK_ALLOW_KEYPAIR=1`).
The embedder allowlist is `ALLOWED_EMBED_ORIGINS` (https only, enforced by CSP `frame-ancestors` and at every session mint); optional tenants via `WEB_SDK_TENANTS`. Write-back (`web-action` fence) is
default-deny: `WEB_SDK_ACTION_CEILING` ∩ the page's `allowedActions`, auto-runs once in a live answer (`openUrl` needs a click), and the page's `onAction` does the work. Never set `WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1` on a deployed edge.
Scripts read only `apps/web-sdk/.env`; live deploy/e2e touch shared Snowflake and Cloudflare, so ask first. Examples: `examples/superstore-360/web-sdk/`. Skills: `web-sdk-deploy`, `web-sdk-deploy-edge-node`, `web-sdk-teardown`.

## Jira

See `docs/jira/jira-install.md`, `docs/jira/jira-architecture.md` and `docs/jira/jira-troubleshooting.md`. Jira Cloud only (Software and Service Management), as a Forge
app installed privately with the Forge CLI (Connect takes no new apps); no Native App, no Data Center. The app runs no Forge functions: modules call the edge through
`invokeRemote` with a Forge Invocation Token (FIT), which the edge verifies (`jira-edge/src/forge-fit.ts`: full app ARI as `aud`, `JIRA_ALLOWED_INSTALLATIONS`,
`JIRA_FORGE_ENVIRONMENTS`, jti replay). `view.getContext()` is never trusted for identity. The SPA streams from the edge directly (manifest `fetch.client`); Forge calls
cannot stream. Auth: `JIRA_AUTH_MODE=external-oauth|keypair-service|pat|local-pat` (`keypair-service` needs `JIRA_ALLOW_KEYPAIR=1`). In `external-oauth` the edge is a
custom External OAuth issuer (`edge-core/src/oauth-issuer.ts`): it maps the user to `LOGIN_NAME` (`JIRA_USER_MAP`, else the email from `/myself`, fail closed when hidden),
signs a 10-minute JWT and seals it in the edge session; Snowflake trusts the edge's RSA key. Write-back (`jira-action` fence) is default-deny: `JIRA_WRITEBACK_KINDS` ∩ the
project's settings (a project property only project admins write, from the app's settings page); writes wait for Confirm; `openIssue` and `searchJql` only navigate and need just the
ceiling. Comment bot: Forge comment triggers reach `/api/jira/events`; the edge forwards only comments that @mention the app or start with `JIRA_BOT_TRIGGER` (default
`/snowflake`), re-reads the author from Jira (the FIT does not sign the body) and mints that author's token; the server acks within 5 s and replies in a comment. Bot
write-back needs `JIRA_BOT_WRITEBACK_KINDS` and the commenter's own Jira permission per action. `JIRA_STATE_TABLE` is required in production unless `JIRA_SINGLE_REPLICA=1`.
JSM portal is off unless `JIRA_PORTAL_AUTH_MODE=keypair-service`; the server's portal guard (`jira-server/src/portal.ts`) scopes threads per customer. Scripts read only
`apps/jira/.env`; `JIRA_API_KEY` (an org admin key) is for read-only script checks and is never deployed. Live deploy, Forge install and e2e touch shared Snowflake,
Cloudflare and the Jira site, so ask first; live e2e runs only on the sandbox site in its own e2e projects (JSM specs: their own projects on the main site) and never touches other
projects. The Forge CLI needs Node 22.23.4+ (or 24.22.1+). `@forge/bridge` is under the Atlassian Developer Terms, not an OSS license: keep it a dependency, never vendor it.
Skills: `jira-deploy`, `jira-deploy-edge-node`, `jira-teardown`, `jira-e2e`.
