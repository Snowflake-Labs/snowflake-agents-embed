# ServiceNow install guide

Snowflake Agents for ServiceNow is a Fluent scoped app (`apps/servicenow/sn-app`) whose bridge UI page `x_<scope>_chat.do` frames
the chat SPA served by an edge (Cloudflare Worker or self-hosted Node) at `/embed/`, in front of an SPCS service. The app adds
a **Snowflake Agents** tab to every Service Operations Workspace record page and an Employee Center page; Service Portal uses the *Snowflake Agents Chat* widget.
Complete the [master install guide](../install-guide.md) first (Snowflake account, Cortex agent). There is no Native App and no
Streamlit wizard; configuration is `apps/servicenow/.env` (copy `apps/servicenow/.env.example`). See also
[authentication-patterns.md](../authentication-patterns.md#servicenow).

Cortex Code operators: [`skills/servicenow-deploy`](../../skills/servicenow-deploy/SKILL.md),
[`skills/servicenow-deploy-edge-node`](../../skills/servicenow-deploy-edge-node/SKILL.md) (self-hosted Node edge) and
[`skills/servicenow-teardown`](../../skills/servicenow-teardown/SKILL.md). Scripts under `apps/servicenow/scripts/` are invoked
with `bash`.

Other ServiceNow docs:

- [servicenow-troubleshooting.md](servicenow-troubleshooting.md): symptom-driven fixes, by ID (`N1`..).
- [servicenow-private-connectivity.md](servicenow-private-connectivity.md): `hybrid` and `privatelink` network modes.

> **Validation status.** Unit tests for the SPA, server and edge, `now-sdk build --frozenKeys` and the Worker dry-run bundle pass
> in CI. Verified live on a Brazil-release PDI (2026-12-07): an external iframe loads in Service Operations Workspace and Employee
> Center with no CSP violation; the scoped app installs with the OAuth client; its ATF suite passes; a `GlideJWTAPI` token (RS256,
> our `iss`/`sub`/`aud`/`scp`/`exp`/`jti`, nothing extra) is accepted by Snowflake External OAuth and the chat signs in as the
> ServiceNow user through the edge and SPCS. The Workspace tab and the Employee Center page ship with the app and
> are verified live. The live suites run on demand against a PDI ([Appendix B](#appendix-b-e2e)).
> **Not tested or supported:** the ServiceNow mobile app, Classic UI forms (UI macros, formatters), Virtual Agent and Now Assist
> panels ([§ 13](#13-conversational-channels-roadmap)).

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
13. [Conversational channels (roadmap)](#13-conversational-channels-roadmap)

- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e](#appendix-b-e2e)
- [Appendix C. Environment reference](#appendix-c-environment-reference)

## 1. Prerequisites

On top of the [master install guide](../install-guide.md) prerequisites:

| Tool / access | Notes |
|---|---|
| ServiceNow instance | Production, sub-production or a free Personal Developer Instance ([§ 1.1](#11-get-a-test-instance-pdi)). Try a PDI or sub-production first. The Workspace tab needs Service Operations Workspace (other configurable workspaces can place the bridge page with UI Builder's iFrame component); portals need Employee Center or Service Portal. |
| ServiceNow admin | Installs the scoped app, creates the OAuth client and JWT provider, sets system properties, places the portal widget (and, outside SOW, the bridge page in UI Builder) and grants `x_<scope>.user`. |
| ServiceNow SDK (`now-sdk`) | `npm i -g @servicenow/sdk` (4.6 or later; Node 20.18+). `deploy-sn.sh` runs `now-sdk build` and `now-sdk install` non-interactively with the OAuth client. |
| Inbound OAuth client | Client credentials grant for `now-sdk` and the scripts ([§ 1.1](#11-get-a-test-instance-pdi) step 5). Its Client ID and secret go in `.env`. |
| `snow` CLI | A connection with ACCOUNTADMIN (bootstrap, secrets, network policy, integration) and SYSADMIN (the service). |
| Docker | Builds and pushes the `linux/amd64` server image (buildx on Apple silicon). Must be running before `deploy-spcs.sh`. |
| Cloudflare account and `wrangler` | `npx wrangler login` once. Hosts the edge Worker `agents-embed-servicenow`. Self-hosted instead: [`servicenow-deploy-edge-node`](../../skills/servicenow-deploy-edge-node/SKILL.md). |
| `openssl`, `keytool` | `setup-cert.sh` generates the JWT signing key and its Java keystore (`external-oauth`). |
| A Cortex agent | `AGENTS_SN_USER` needs `USAGE` on the agent, its database and schema, and on its tools (semantic views, warehouse, MCP connectors). |

Do not run another host's scripts for a ServiceNow install: it has its own database (`AGENTS_SN_APP_DB`), pool
(`AGENTS_SN_APP_POOL`), service user (`AGENTS_SN_SVC`) and Worker.

### 1.1 Get a test instance (PDI)

A Personal Developer Instance is free and enough for every step in this guide and the live e2e.

1. Sign up for a ServiceNow ID at [developer.servicenow.com](https://developer.servicenow.com) with your work email, verify the
   email and accept the Developer Program terms.
2. Click **Request Instance**, pick the latest release and wait for provisioning. Note the instance URL
   (`https://dev000000.service-now.com`) and the admin password. **Manage instance → Credentials** shows or resets it.
3. Sign in once at `https://dev000000.service-now.com/login.do` and set a new admin password when the instance asks
   (`login_cpw.do`). Until you do, scripted sign-ins land on the change-password page and REST calls fail.
4. Check that **Service Operations Workspace** (`/now/sow`) and **Employee Center** (`/esc`) are active. Read `sys_scope` for
   `sn_sow*` and `sn_ex_sp`, not `sys_store_app`, which the REST API refuses (403, API-level ACL).
5. Create the inbound OAuth client. New PDIs block REST basic auth unless the user has `snc_basic_auth_api_access`
   ([KB3139928](https://support.servicenow.com/kb?id=kb_article_view&sysparm_article=KB3139928), API Access Policies), so the
   scripts use OAuth client credentials instead:
   1. **System Properties**: create (or set) `glide.oauth.inbound.client.credential.grant_type.enabled`, type `true | false`,
      value `true`. Without it the token endpoint answers `401 access_denied` for every client.
   2. **System OAuth → Application Registry → New → New Inbound Integration Experience → New Integration → OAuth Client
      Credentials Grant.** Name it (for example `Snowflake Agents scripts`), type a **Provider Name** (any value), set
      **OAuth application user** to an admin whose `sys_user` **Identity Type** is **Human** (the SDK installer requires it),
      leave **Allow access only to APIs in selected scope** unchecked, save, and skip the auth scope warning.
   3. Copy the Client ID and Client Secret into `SERVICENOW_OAUTH_CLIENT_ID` and `SERVICENOW_OAUTH_CLIENT_SECRET`.
6. Keep the PDI alive. A PDI is reclaimed after 10 days without a sign-in at `/login.do` (visiting the developer portal does not
   count), and it hibernates when idle. `bash apps/servicenow/scripts/pdi-keepalive.sh` signs in headlessly; schedule it weekly.
   A reclaimed PDI cannot be restored: request a new one and run `deploy-sn.sh --create` and `setup-cert.sh` again. Everything on
   the instance is rebuilt from git.

## 2. Platform constraints

- **The chat runs in an iframe on the edge origin.** The bridge page is served from the instance; it frames
  `<edge>/embed/?inst=<instance origin>`. The edge sends CSP `frame-ancestors` with `ALLOWED_ORIGIN` (the instance origins), so
  no other site can frame it. Service Operations Workspace sends no CSP and Employee Center sends only `frame-ancestors`, so
  neither blocks the frame. If your instance adds a `frame-src` policy (`sys_response_header`), add the edge origin to it.
- **The two sides talk over `postMessage`.** The bridge page accepts messages only from the edge window and origin; the SPA pins
  the `inst` origin and, where the browser reports it, checks it against `location.ancestorOrigins`. Messages are `init` (record
  context, user, settings), `getJwt` (a ServiceNow-signed JWT) and `action` (write-back). Each request times out after 15 s.
  Nothing is posted with `'*'`.
- **No Next Experience UI component.** A `now-cli` component would integrate natively with UI Builder, but `now-cli` and `snc`
  authenticate only with a profile or a username and password (basic auth), which new PDIs block on the REST API. The bridge page
  ships in the same Fluent app as everything else and installs with the OAuth client. The cost: navigation actions move the top
  window instead of opening a workspace tab.
- **The Workspace tab is data, not a UI Builder edit.** SOW record pages build their tabs from routes on extension points
  (*SOW - Record tabs left / middle / right*). The app adds a route, a page collection and a variant there, so it installs and
  uninstalls with the app and needs no UI Builder session. The iFrame component takes its height in pixels only
  ([§ 4 step 10](#4-install-path-a)).
- **Fluent is a static DSL.** `.now.ts` files allow no type annotations, loops or helper calls; a helper call compiles to the
  literal `Symbol(CallExpressionShape)`. Scripts in Fluent records are literal strings.
- **The scope is per instance.** Scoped app names start with the instance's vendor prefix (`glide.appcreator.company.code`,
  for example `x_1234567_`) and are at most 18 characters. The source uses the placeholder `x_sfagents`; `deploy-sn.sh` renders
  `SERVICENOW_SCOPE` into a temp copy. Rendered values are never committed.

## 3. How it fits together

- The bridge page `x_<scope>_chat.do` sits in the **Snowflake Agents** tab of every SOW record page and in the Employee Center
  page **Ask Snowflake**, both installed by the app (or wherever an admin adds the iFrame or widget). Its URL carries the page
  author's settings (`fields`, `kinds`, `updatable`, `create`, `agent` and more); on a workspace record page it reads `table` and
  `sys_id` from the Workspace URL ([§ 4 step 10](#4-install-path-a)).
- The bridge page calls the scoped Scripted REST API `/api/<scope>/agents/{config,context,jwt,action}` with the user's session
  (`X-UserToken`). Every route needs `x_<scope>.user`. `SnowflakeAgentsService` reads and writes with `GlideRecordSecure`, so the
  user's ACLs apply.
- The bridge page frames `<edge>/embed/`. The SPA asks the edge for `/session/info` (the auth mode) and the bridge for `init`,
  then mints an edge session: `/session/jwt` (`external-oauth`), `/session/oauth` (`snowflake-oauth`) or `/session/service`.
- The edge proxies `/api/*` (and `/oauth/*` in `snowflake-oauth`) to SPCS and attaches the service PAT.

```
Workspace / portal page ──iFrame or widget──▶ bridge page x_<scope>_chat.do (instance origin)
   │ Scripted REST /api/<scope>/agents/* (GlideRecordSecure, GlideJWTAPI)   │ postMessage
   ▼                                                                         ▼
 JWT provider (keystore)                         <edge>/embed/ SPA ──X-Edge-Session──▶ edge ──SPCS_PAT──▶ SPCS AGENTS_SN ──▶ Cortex
                                                                                                    (user's Snowflake token)
```

## 4. Install (Path A)

Run from the repo root. Every script reads only `apps/servicenow/.env`, fails loudly, and never modifies an existing resource
without a flag. Start with:

```bash
cp apps/servicenow/.env.example apps/servicenow/.env && chmod 600 apps/servicenow/.env
# fill the required keys (the file explains each), then:
bash apps/servicenow/scripts/validate-env.sh
```

Keep comments in `.env` on their own line: the scripts read everything after `=` as the value.

1. **Bootstrap Snowflake.** Run `apps/servicenow/scripts/bootstrap-snowflake.sql` as ACCOUNTADMIN
   (`snow sql -c <conn> -f apps/servicenow/scripts/bootstrap-snowflake.sql`). It is idempotent and creates the database
   `AGENTS_SN_APP_DB` (schemas `PUBLIC` and `CONFIG`), `PUBLIC.IMAGE_REPO`, the pool `AGENTS_SN_APP_POOL`, the egress rule
   `PUBLIC.SF_EGRESS` and integration `AGENTS_SN_EAI`, the `CONFIG` secrets, the role `AGENTS_SN_USER` and the service user
   `AGENTS_SN_SVC`, and grants SYSADMIN what it needs to own the service.

2. **Create the edge PAT** for the service user.

   ```bash
   bash apps/servicenow/scripts/mint-svc-pat.sh -c <conn>            # plan: prints the statement
   bash apps/servicenow/scripts/mint-svc-pat.sh -c <conn> --apply
   ```

   It runs `ALTER USER AGENTS_SN_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SN_EDGE ROLE_RESTRICTION = 'AGENTS_SN_USER'
   DAYS_TO_EXPIRY = 90` and writes the token to `SPCS_PAT` without printing it. It refuses when `SPCS_PAT` is already set or the
   token exists; `--replace` removes the old token and mints a new one. Snowflake refuses a PAT for a user without a network
   policy, so do step 3 before you use it.

3. **Restrict the service user's network policy.**

   ```bash
   bash apps/servicenow/scripts/set-svc-network-policy.sh -c <conn>          # dry run: prints the policy
   bash apps/servicenow/scripts/set-svc-network-policy.sh -c <conn> --apply
   ```

   The policy `AGENTS_SN_INGRESS_POLICY` allows Cloudflare's published ranges plus the SPCS NAT range
   ([SPCS NAT egress](../spcs-nat.md)). On a first install the NAT range is unknown: apply, run step 5, and if the first chat fails
   with 390422 re-run the dry run. It prints each IP refused in `LOGIN_HISTORY` or in the service log as a candidate /24 but does
   not add it; check it is the pool NAT, then pass `--nat-cidr <a.b.c.0/24> --apply`. A re-run keeps the ranges already on the
   policy. Account-level policies are never touched.

4. **Fill the container secrets.** Set `SERVICENOW_EDGE_URL` first: the Worker is deployed in step 6, but its URL is known in
   advance (`https://<EDGE_WORKER_NAME>.<account>.workers.dev`, default name `agents-embed-servicenow`).

   ```bash
   bash apps/servicenow/scripts/fill-secrets.sh -c <conn>          # dry run: lists keys as set or empty, never values
   bash apps/servicenow/scripts/fill-secrets.sh -c <conn> --apply
   ```

   It writes `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST`, `ALLOWED_ORIGINS` (the edge origin, `SERVICENOW_EDGE_URL`: the chat is served by the edge, so its API calls come from there), `SERVICENOW_SHARED_SECRET` and
   `SNOWFLAKE_PAT` (and `SNOWFLAKE_PRIVATE_KEY` for `keypair-service`) to `AGENTS_SN_APP_DB.CONFIG` through a mode-600 temp file
   that is removed on exit. In `external-oauth` and `snowflake-oauth` leave `SNOWFLAKE_PAT` empty.

5. **Create the service.**

   ```bash
   bash apps/servicenow/scripts/deploy-spcs.sh --create -c <conn>
   ```

   It builds and pushes the image, renders `apps/servicenow/service_spec.yml` from `.env` and runs
   `CREATE SERVICE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN` as SYSADMIN, waits for `READY`, grants the service's endpoint role to
   `AGENTS_SN_USER` and writes the ingress URL to `SPCS_BASE`, replacing an older value from a dropped service.
   The closing smoke test is skipped until the edge exists; run `smoke-test.sh` after step 6. Later deploys drop `--create` and
   pin the image digest.

6. **Deploy the edge.**

   ```bash
   bash apps/servicenow/scripts/set-edge-secrets.sh --create
   bash apps/servicenow/scripts/deploy-edge.sh --create
   ```

   `set-edge-secrets.sh` generates `EDGE_SESSION_SECRET` if it is empty and pushes the edge secrets without echoing them.
   `deploy-edge.sh` builds the SPA, assembles `packages/servicenow-edge/dist/embed/` and deploys the Worker with it. Check that
   `SERVICENOW_EDGE_URL` is the Worker's https origin, and put the instance origin (`https://dev000000.service-now.com`, no path)
   in `ALLOWED_ORIGIN`. For `hybrid` or `privatelink` pass the flag to both scripts ([§ 8](#8-network-modes)).

7. **Install the scoped app.**

   ```bash
   bash apps/servicenow/scripts/deploy-sn.sh --create --dry-run   # render and build only
   bash apps/servicenow/scripts/deploy-sn.sh --create
   ```

   It renders `apps/servicenow/sn-app` with `SERVICENOW_SCOPE` into a temp copy (the tracked placeholder `x_sfagents` stays),
   runs `now-sdk build --frozenKeys` and `now-sdk install` in CI mode with the OAuth client (`SN_SDK_AUTH_TYPE=oauth`), and sets
   the instance-specific properties from `.env`: `edge_url`, `auth_mode`, `default_agent`, `snowflake_account_url`,
   `snowflake_role`, `jwt_issuer` and `jwt_user_claim`. Write-back properties stay at their default-deny values
   ([§ 9](#9-write-back-and-admin-ceiling)). Later runs drop `--create`; changing a property that already has a value needs
   `--update`. `--skip-build` reuses the last build. In `external-oauth`, an empty `x_<scope>.jwt_provider` is linked to an
   existing JWT provider `Snowflake Agents (<scope>)`; on a first install there is none yet, and step 8 creates it.

   The app contains the roles `x_<scope>.user` and `x_<scope>.admin`, 14 `x_<scope>.*` system properties, the script include
   `SnowflakeAgentsService`, the Scripted REST API `agents`, the audit table `x_<scope>_action_log`, the bridge UI page
   `x_<scope>_chat.do`, the portal widget `x-sfagents-chat` and the ATF suite *Snowflake Agents (Unofficial)*.

8. **`external-oauth` only: create the signing key and the Snowflake integration.** The scoped app must be installed (step 7).
   1. `bash apps/servicenow/scripts/setup-cert.sh`. It generates an RSA 2048 key and certificate, wraps them in a Java keystore,
      uploads it to `sys_certificate`, creates the JWT keys record (`jwt_keystore_aliases`) and the JWT provider (`jwt_provider`),
      sets `x_<scope>.jwt_provider`, and writes `SERVICENOW_JWT_PUBLIC_KEY` to `.env`. The private key stays in the instance; the
      local copy is deleted on exit. If the provider already exists (a re-install, or an install that emptied the property),
      `setup-cert.sh --link` points the property at it without a new key.
   2. Create the integration from the commented template at the end of `bootstrap-snowflake.sql`, as ACCOUNTADMIN.
      `setup-cert.sh --print` prints it filled in; `--print-key` prints only the key body:

      ```sql
      CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SN_EXTOAUTH
        TYPE = EXTERNAL_OAUTH  ENABLED = TRUE  EXTERNAL_OAUTH_TYPE = CUSTOM
        EXTERNAL_OAUTH_ISSUER = 'https://dev000000.service-now.com'               -- = SERVICENOW_JWT_ISSUER
        EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '<setup-cert.sh --print-key>'
        EXTERNAL_OAUTH_AUDIENCE_LIST = ('https://<org>-<account>.snowflakecomputing.com')  -- = SERVICENOW_JWT_AUDIENCE
        EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
        EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
        EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
        EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')
        EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';
      ```

      The audience is the hyphenated account URL, not the locator URL. The blocked roles list keeps a signed JWT from asking for
      an admin role. Re-run `set-edge-secrets.sh` and `deploy-edge.sh` so the edge has the new public key.

   `snowflake-oauth` instead needs a Snowflake OAuth integration (`OAUTH_CLIENT = CUSTOM`, redirect URI
   `<SERVICENOW_EDGE_URL>/oauth/callback`) and its client in `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` and `OAUTH_REDIRECT_URI`
   ([§ 7](#7-auth-modes)).

9. **Give users access.**
   - Grant `x_<scope>.user` to the users or a group (User Administration → Groups → Roles). `x_<scope>.admin` contains it and
     can read the action log and the properties.
   - `external-oauth`: each user's `user_name` (or the column in `x_<scope>.jwt_user_claim`: `employee_number` or `email`) must
     equal their Snowflake `LOGIN_NAME`. It becomes the JWT `sub`. Grant those Snowflake users `AGENTS_SN_USER`, and make sure
     their network policy allows the SPCS NAT range ([§ 8](#8-network-modes)).

     > **Warning: do not use `email` unless users cannot change it.** On many instances users can edit their own `sys_user.email`
     > from their profile, and `user_admin` can edit anyone's. Whoever can set the email can sign the JWT `sub` for another
     > person and use Snowflake as them. Set `jwt_user_claim` to `email` only when a write ACL on `sys_user.email` restricts it to
     > admins, or SSO, LDAP or SCIM masters it and overwrites local edits. Earlier releases defaulted to `email`: an install that
     > relies on it must now set `SERVICENOW_USER_CLAIM=email` (or the property) explicitly, after locking the field down.
     > Upgrading the app keeps an existing property value, but `deploy-sn.sh --update` with `SERVICENOW_USER_CLAIM` unset now
     > writes `user_name`.

10. **Where the chat appears.** The app installs two placements; nothing to configure in UI Builder.

    **Service Operations Workspace.** Every saved record (incident, problem, change, request, any table) gets a **Snowflake
    Agents** tab beside Overview, Details and Related records. The chat sits next to the record's Record Information panel and
    knows which record is open: the bridge page reads the table and sys_id from the Workspace URL (it is same-origin), so the
    agent can answer about the record and act on it.

    ![Service Operations Workspace incident with the Snowflake Agents tab open next to Record Information](images/servicenow-sow-tab.png)

    The tab is a route on the SOW extension point *SOW - Record tabs left*, with a page variant that holds UI Builder's iFrame
    component (`workspace-tab.now.ts`). The iFrame URL sets the page-author settings for the tab: context fields `number`,
    `short_description`, `state`, `priority`, `urgency`, `impact`, `assignment_group` and `category`; every write-back kind;
    `updatable=urgency,impact`; `create=incident_task`. The instance properties and the edge ceiling still clamp all of them
    ([§ 9](#9-write-back-and-admin-ceiling)), so with the default properties the tab chats and reads context but cannot write.

    **Employee Center.** The page **Ask Snowflake** (`/esc?id=sfagents_chat`, any portal works) holds the **Snowflake Agents
    Chat** widget, for users with `x_<scope>.user`. Its instance enables `createRecord` on `incident` and `openUrl`, again clamped
    by the instance ceiling.

    ![Employee Center Ask Snowflake page with the chat widget](images/servicenow-portal.png)

    **Elsewhere.** Add the widget to any other portal page in Page Designer (`/$spd.do`); its options are `agent`, `height`
    (default 640), `fields`, `kinds`, `updatable`, `create` and `table`, and on a ticket page it passes the URL's `table` and
    `sys_id` as the record. For another Next Experience workspace, add UI Builder's **iFrame** component to its record page with
    source `/x_<scope>_chat.do?ws=<workspace path>&...`, height in pixels (the component ignores `%` and `calc()`), sandbox off
    and top navigation allowed; the bridge page reads the record from the URL. The bridge page settings:

    | Parameter | Meaning |
    |---|---|
    | `table`, `sys_id` | The current record (sent as context, and the target of journal and field actions). Default: read from a `/now/<workspace>/record/<table>/<sys_id>` parent URL |
    | `fields` | Comma-separated fields sent as context, at most 25, filtered by the user's read ACLs |
    | `kinds` | Comma-separated write-back kinds the author enables; clamped to `x_<scope>.writeback_kinds` |
    | `updatable` | Fields `updateField` may set; clamped to `x_<scope>.updatable_fields` for the table |
    | `create` | Tables `createRecord` may insert into; clamped to `x_<scope>.create_tables` |
    | `agent` | Agent FQN; default `x_<scope>.default_agent` |
    | `surface`, `surface_name` | `workspace` (default) or `portal`, and a name sent as context |
    | `ws`, `portal` | Workspace path for navigation (default: from the parent URL, else `sow`); portal suffix (default `esc`) |
    | `theme` | `light` or `dark` |

11. **Check the install.**

    ```bash
    bash apps/servicenow/scripts/validate-env.sh --live
    CONN=<snow connection> bash apps/servicenow/scripts/smoke-test.sh
    bash apps/servicenow/scripts/run-atf.sh
    ```

    `--live` checks the OAuth client, the scoped app's properties, the Worker's secret names, and probes the edge for drift between
    `.env` and what is deployed. `run-atf.sh` runs the ATF suite through the CI/CD API. Then open a record and ask a question
    ([§ 10](#10-verify)).

## 5. Updates

| Change | Run |
|---|---|
| Server code (`servicenow-server`, `cortex-server`) | `deploy-spcs.sh` (builds, pushes, rolls onto the new digest, smoke test) |
| UI code (`servicenow`, `chat-core`) or edge code | `deploy-edge.sh` (the SPA ships with the edge). Users reload the page. |
| Scoped app (`apps/servicenow/sn-app`) | `deploy-sn.sh`. Commit the updated `src/fluent/generated/keys.ts` with the change. |
| An edge secret | edit `.env`, `set-edge-secrets.sh`, then `deploy-edge.sh` |
| A container secret (`CONFIG.*`) | edit `.env`, `fill-secrets.sh --apply --restart` |
| `SERVICENOW_EDGE_URL`, the agent, the Snowflake role or account URL | `deploy-sn.sh --update` (properties), and `set-edge-secrets.sh` + `deploy-edge.sh` when the edge reads it |

**Spec changes.** `deploy-spcs.sh` without `--create` keeps the deployed spec and swaps only the image digest. Apply a spec edit
(write-back ceiling, feature flags, auth mode) as SYSADMIN: `DESCRIBE SERVICE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN`, copy `spec`, make
the edit, then `ALTER SERVICE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN FROM SPECIFICATION $$ ... $$`.

**Switching the auth mode.**

1. Set `SERVICENOW_AUTH_MODE` in `.env` and fill the keys the new mode needs ([§ 7](#7-auth-modes)).
2. `fill-secrets.sh --apply`.
3. Change `SERVICENOW_AUTH_MODE` in the live spec as above. `keypair-service` also needs `SERVICENOW_ALLOW_KEYPAIR: "1"`,
   `SNOWFLAKE_USER` and the `SNOWFLAKE_PRIVATE_KEY` secret mount, which `deploy-spcs.sh --create` adds.
4. `set-edge-secrets.sh`, then `deploy-edge.sh`; then `deploy-sn.sh --update` (the `auth_mode` property).
5. `validate-env.sh --live` reports any side that still runs the old mode ([N16](servicenow-troubleshooting.md#n16)).

## 6. Per-environment checklist

Every value below changes per instance or per Snowflake account. Nothing else does.

| Value | Where it comes from | Used by |
|---|---|---|
| `SERVICENOW_INSTANCE_URL` | The instance URL, `https://<name>.service-now.com` | every instance script |
| `SERVICENOW_SCOPE` | `x_` + `glide.appcreator.company.code` + `_sfagents`, at most 18 characters | `deploy-sn.sh` (rendered scope) |
| `SERVICENOW_OAUTH_CLIENT_ID`, `_SECRET` | The inbound OAuth client ([§ 1.1](#11-get-a-test-instance-pdi)) | `now-sdk install`, every instance script |
| `ALLOWED_ORIGIN` | The instance origin(s) that frame the chat, comma-separated, no path | edge (the container allows `SERVICENOW_EDGE_URL`) |
| `SERVICENOW_JWT_ISSUER` | The instance URL (or `x_<scope>.jwt_issuer`) | edge, integration issuer, JWT `iss` |
| `SERVICENOW_JWT_AUDIENCE` | `https://<org>-<account>.snowflakecomputing.com` (lower case) | edge, integration audience, JWT `aud` |
| `SERVICENOW_JWT_PUBLIC_KEY` | `setup-cert.sh` | edge, integration key |
| `SERVICENOW_USER_CLAIM` | `user_name` (default), `employee_number` or `email` (only if users cannot edit it, [§ 4 step 9](#4-install-path-a)) | `x_<scope>.jwt_user_claim` |
| `SERVICENOW_EDGE_URL` | The Worker (or Node edge) https origin | `x_<scope>.edge_url` |
| `SPCS_BASE` | Written by `deploy-spcs.sh --create` (`SHOW ENDPOINTS IN SERVICE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN`) | edge |
| `SNOWFLAKE_AGENTS_ROLE` | Default `AGENTS_SN_USER`; the JWT `scp` role | `x_<scope>.snowflake_role`, integration |
| `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST` | Your agent(s), `DB.SCHEMA.AGENT` | container secrets, `x_<scope>.default_agent` |

A clone from production to sub-production copies the scoped app and its properties but keeps the target's instance URL: update
`ALLOWED_ORIGIN`, the issuer and `edge_url` for the clone, and run `setup-cert.sh` there (keystores do not carry over cleanly).

## 7. Auth modes

`SERVICENOW_AUTH_MODE` selects the mode in `.env`, the container spec and the edge; they must agree. The `x_<scope>.auth_mode`
property is informational. Details and lifetimes: [authentication-patterns.md](../authentication-patterns.md#servicenow).

| Mode | Identity | Notes |
|---|---|---|
| `external-oauth` (default) | The signed-in ServiceNow user | `SnowflakeAgentsService.jwt()` signs an RS256 JWT with `sn_auth.GlideJWTAPI` and the JWT provider (`sub` = `user_name` by default, or `employee_number` or `email`; `aud` = account URL; `scp` = `session:role:<role>`; a fresh `jti`; TTL `x_<scope>.jwt_ttl_s`, default 300 s, 60..900). The edge `/session/jwt` verifies it (RS256 only, 900 s maximum lifetime, 60 s minimum left, a reused `jti` refused per edge process or Worker isolate, so best effort on Workers) and seals it in the edge session. Snowflake maps `sub` to `LOGIN_NAME` through `AGENTS_SN_EXTOAUTH`. |
| `snowflake-oauth` | The signed-in Snowflake user | The user signs in once in a popup (`/oauth/*`, the server's broker). Needs a Snowflake OAuth integration and `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` (or `OAUTH_CLIENT_PRIVATE_KEY`), `OAUTH_REDIRECT_URI` (`<edge>/oauth/callback`) and optional `OAUTH_ROLE` on the container. Use it when you cannot map ServiceNow users to Snowflake login names. |
| `keypair-service` | `SNOWFLAKE_USER` (shared) | Pilot. The container needs `SERVICENOW_ALLOW_KEYPAIR: "1"` in its spec and an unencrypted PKCS#8 key. |
| `pat` | The `SNOWFLAKE_PAT` owner (shared) | Pilot. |
| `local-pat` | PAT owner | Dev only; refused in production or on a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`. |

`keypair-service` and `pat` use `/session/service`: every ServiceNow user acts as one Snowflake identity, the session lasts at
most 1 h, and history is not per user. They need `SERVICENOW_SHARED_SECRET` (32+ characters, `openssl rand -base64 48`) on both
the edge and the container.

> **Warning: `pat` and `keypair-service` are not authenticated at the edge.** `/session/service` checks only the `Origin` and
> `Sec-Fetch-Site` headers and a `parentOrigin` on `ALLOWED_ORIGIN` in the body. Browsers set those, but any other HTTP client
> can send the same values, so anyone who can reach the edge can mint a session and use the shared Snowflake identity with every
> agent its role can reach, without a ServiceNow login. The session records the instance origin, but that is not proof the
> caller came from the instance. `SERVICENOW_SHARED_SECRET` is added by the edge, so it does not stop outside callers. Origin
> checks stop other web pages from framing the chat; they are not access control. Use these modes only for pilots, and put the
> edge behind Cloudflare Access, an IP allowlist (your users' egress ranges) or a private network. Prefer `external-oauth`.

## 8. Network modes

`NETWORK_MODE=public` (default), `hybrid` or `privatelink`; `--public`, `--hybrid` and `--privatelink` on `set-edge-secrets.sh`
and `deploy-edge.sh` override it. `hybrid` and `privatelink` deploy the Worker's `env.privatelink`, which reaches the private
ingress through the `SPCS_VPC` Workers VPC binding and fails closed without it; `SPCS_VPC_SERVICE_ID` must be set. See
[servicenow-private-connectivity.md](servicenow-private-connectivity.md).

Two network hops need Snowflake network policies:

- **Edge to SPCS ingress**, as `AGENTS_SN_SVC` with `SPCS_PAT`: `AGENTS_SN_INGRESS_POLICY` from `set-svc-network-policy.sh`.
- **Container to Cortex**, as the mapped user (`external-oauth`, `snowflake-oauth`) or the shared identity, from the SPCS NAT
  range. Each mapped user's policy must allow that /24 ([N14](servicenow-troubleshooting.md#n14)). Use a dedicated policy for
  test users; never widen a real person's policy to make a test pass.

The ServiceNow instance never calls Snowflake or the edge: only users' browsers reach the edge.

## 9. Write-back and admin ceiling

The agent proposes actions in a `servicenow-action` fenced block. Kinds:

| Kind | Does | Runs in |
|---|---|---|
| `openRecord` | Opens `table` / `sysId`: `/now/<ws>/record/<table>/<sys_id>` in a workspace, `/<portal>?id=form&...` in a portal | Bridge page (top window) |
| `openList` | Opens a list with an optional encoded query | Bridge page (top window) |
| `openUrl` | Opens an https link in a new tab, after the user's Confirm click | Bridge page |
| `addWorkNote`, `addComment` | Adds a work note or a customer-visible comment to the current record | Scripted REST `action` |
| `updateField` | Sets one updatable field on the current record (references and choices by display value) | Scripted REST `action` |
| `createRecord` | Inserts a record into a creatable table, linked to the current record (`<parent table>` or `parent` field) | Scripted REST `action` |

It is default-deny in three layers; the effective kinds are their intersection:

1. **Server ceiling** (`service_spec.yml`): `SERVICENOW_ALLOW_WRITEBACK` and `SERVICENOW_WRITEBACK_KINDS`, published at
   `/api/config`. Unset means off.
2. **Instance ceiling** (system properties, `x_<scope>.admin`): `allow_writeback` (default `false`), `writeback_kinds` (default
   empty), `updatable_fields` (JSON, table to fields, default `{}`) and `create_tables` (default empty). The bridge page clamps the
   author's settings to them, and `SnowflakeAgentsService.action()` checks them again on every write.
3. **Page author** (the bridge URL or widget options): `kinds`, `updatable`, `create`.

Writes run as the signed-in user with `GlideRecordSecure`, so ACLs, business rules and data policies apply. Every write attempt,
applied or refused, is a row in `x_<scope>_action_log` (user, kind, table, record, outcome, detail; readable by
`x_<scope>.admin`).

![Admin view of the Snowflake Agents action log: applied and refused write-back attempts per user](images/servicenow-action-log.png)

**Instance navigation (`openRecord`, `openList`) auto-applies once; writes and `openUrl` wait for the user's Confirm click.**
ServiceNow writes change a system of record (and can notify customers through comments), so the chip asks first. The Confirm
prompt shows what will be written, including every field and value of a `createRecord`. `openUrl` also waits, and its prompt shows
the link and its host: text in a record or in Snowflake data can carry a prompt injection that makes the agent build a link to another
site with data in its query string, so the user must see the link before it opens. Leave `openUrl` out of the ceilings if users do
not need it.

![The agent adding a work note from the Snowflake Agents tab: the user confirms, and the note appears in the incident's Activity](images/servicenow-writeback.gif)

![The write-back chip waiting for Confirm in the Snowflake Agents tab](images/servicenow-sow-writeback-confirm.png)

![The incident's Overview tab after Confirm, with the agent's work note at the top of Activity](images/servicenow-sow-writeback-applied.png)

**Navigation moves the top window.** The bridge page is not a UI Builder component, so `openRecord` and `openList` navigate the
whole workspace instead of opening a workspace tab.

The instance ceiling as an admin sees it (System Properties, filtered to the app's scope):

![System Properties list with the Snowflake Agents properties](images/servicenow-properties.png)

Example instance settings for incident triage:

```
x_<scope>.allow_writeback   = true
x_<scope>.writeback_kinds   = openRecord,openList,addWorkNote,updateField,createRecord
x_<scope>.updatable_fields  = {"incident":["urgency","assignment_group"]}
x_<scope>.create_tables     = incident_task
```

## 10. Verify

`smoke-test.sh` runs these read-only checks; `deploy-spcs.sh` runs it at the end. It needs no ServiceNow session and waits up to
`SMOKE_WAIT_S` seconds (default 120) for a fresh edge to settle.

```bash
CONN=<snow connection> bash apps/servicenow/scripts/smoke-test.sh
```

| Check | Expect |
|---|---|
| Edge `/healthz` | 200 `ok` (Worker and Node edge) |
| `/session/info` | The mode in `SERVICENOW_AUTH_MODE` |
| `/embed/` | 200, CSP `frame-ancestors` lists `SERVICENOW_INSTANCE_URL` and no `localhost`; HSTS |
| Other paths (`/session/info`) | CSP `frame-ancestors 'none'` |
| `/api/agents` unauthenticated, and with a junk Bearer token | 401 or 403 |
| Cross-site `Origin` on `/api/config` | 403 |
| Cross-site `Origin` on `/session/service` | 403 or 409 |
| `/session/jwt` with a junk JWT and an unlisted `parentOrigin` | 403 or 409 |
| `/api/token` and an encoded traversal to it | 404 (traversal 400 or 404) |
| Oversize `POST /api/agent/run` | 400, 401, 403 or 413 (the Worker answers 400) |
| `/sdk.js` (any file outside `/embed/`) | 404 |
| Service `READY` | Only with `CONN` or `SERVICE` set and `snow` installed (default `AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN`) |
| Instance `/api/<scope>/agents/config` | 200; only with `SERVICENOW_OAUTH_CLIENT_ID` and `SERVICENOW_SCOPE` in `.env` |

`validate-env.sh --live` then compares `.env` with what is deployed: the OAuth client token, the scoped app's version and
properties, the Worker's secret names, the edge's auth mode and `ALLOWED_ORIGIN`, and whether the edge reaches the container with
`SPCS_BASE` and `SPCS_PAT` in the same auth mode. In `external-oauth` and `snowflake-oauth` a sessionless `/api/config` 401 with a
JSON `"error"` body is the container answering, so it passes; a 401 with `"responseType":"ERROR_UNAUTHORIZED"` is the SPCS ingress
refusing the PAT and fails. It sends no user credential and changes nothing. `run-atf.sh` runs the ATF
suite *Snowflake Agents (Unofficial)* (default-deny write-back, allowlists, a work note, ACL-filtered context, JWT preconditions)
and exits non-zero on a failure.

Last, as a user with `x_<scope>.user` whose Snowflake user exists, open an incident in Service Operations Workspace, switch to
the **Snowflake Agents** tab and ask about the record; then ask a data question. In Employee Center, open
`/esc?id=sfagents_chat`. For a check outside a workspace, open
`https://dev000000.service-now.com/x_<scope>_chat.do?table=incident&sys_id=<sys_id>` directly.

![The agent answering from the open incident's context in the Snowflake Agents tab](images/servicenow-sow-context.png)

![A chart answer in the Snowflake Agents tab](images/servicenow-sow-chart.png)

Offline checks (no instance, no account): `npm test -w packages/servicenow`, `npm test -w packages/servicenow-server`,
`npm test -w packages/servicenow-edge`, `npx now-sdk build --frozenKeys` in `apps/servicenow/sn-app` (after `npm ci` there) and
`bash apps/servicenow/scripts/tests/dry-run.sh`.

## 11. Operations

**Logs.** Container:
`SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN', 0, 'agents-sn-app', 100);`.
Worker: `npx wrangler tail agents-embed-servicenow` (from `packages/servicenow-edge`). Instance: System Logs → All
(`source=x_<scope>`), REST API calls in System Logs → REST Messages, and the action log table `x_<scope>_action_log`. No component
logs a JWT, session or PAT.

**Service PAT (`SPCS_PAT`).** 90 days by default. Before it expires, run `mint-svc-pat.sh -c <conn> --apply --replace` (it
removes the old token and writes the new one to `.env`), then `set-edge-secrets.sh` and `deploy-edge.sh`, and check with
`smoke-test.sh`. The edge fails between the remove and the push, so do it in a quiet window.

**Signing key.** `setup-cert.sh --rotate` creates a new keystore and JWT keys record, points the JWT provider at it and prints the
new public key. Set it as `EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2` on `AGENTS_SN_EXTOAUTH` so both keys verify during the switch, push the
edge secrets and deploy the edge, then move the new key to `EXTERNAL_OAUTH_RSA_PUBLIC_KEY`, unset `_2` and delete the old keystore.

**OAuth client.** Rotate its secret in the Application Registry, update `SERVICENOW_OAUTH_CLIENT_SECRET`, and run
`validate-env.sh --live`. Only the scripts use it; users are not affected.

**Shared secret** (`pat`, `keypair-service`). New value in `.env`, `fill-secrets.sh --apply --restart`, `set-edge-secrets.sh`,
`deploy-edge.sh`. Sessions minted with the old secret stop working; users reload.

**Users.** Each user needs `x_<scope>.user` and, in `external-oauth`, a `jwt_user_claim` value equal to a Snowflake `LOGIN_NAME`
whose network policy allows the SPCS NAT range. Removing the role removes access.

**PDI upkeep.** Run `pdi-keepalive.sh` weekly ([§ 1.1](#11-get-a-test-instance-pdi)). A hibernating PDI answers with a sign-in or
wake page; wake it from the developer portal.

## 12. Tear down

Check you are in the right Snowflake account first (`SELECT CURRENT_ACCOUNT_NAME();`) and the right instance (`SERVICENOW_INSTANCE_URL`).

**ServiceNow.** Remove the iFrame component or page variant in UI Builder and the widget from portal pages. Then uninstall the
scoped app (System Applications → My Company Applications → *Snowflake Agents (Unofficial)* → Uninstall; this drops its tables,
including the action log, so export it first if you need it). Delete the JWT provider, the JWT keys record and the keystore
(`setup-cert.sh` names them), and deactivate the OAuth client if nothing else uses it. `teardown.sh` does the ServiceNow part for e2e
stacks.

**Edge.** `npx wrangler delete agents-embed-servicenow` (and `--env privatelink` for a hybrid or privatelink install), or stop the
Node edge.

**Snowflake.** Drop the network policy first: Snowflake refuses to drop a policy that a user still carries. The script unsets it
from `AGENTS_SN_SVC` and any `AGENTS_SN_*` or `SN_E2E_*` user, then drops it; a policy on any other user is reported and left:

```bash
bash apps/servicenow/scripts/teardown.sh --drop-ingress-policy -c <conn>              # plan
bash apps/servicenow/scripts/teardown.sh down --yes --drop-ingress-policy -c <conn>
```

Save the end-user role's grants (the agent, its tools, the warehouse) so a re-install can restore them:

```bash
bash scripts/role-grants.sh save --host servicenow --exclude-db AGENTS_SN_APP_DB -c <conn>
```

Then, as ACCOUNTADMIN:

```sql
DROP SERVICE IF EXISTS AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN;
DROP SECURITY INTEGRATION IF EXISTS AGENTS_SN_EXTOAUTH;
DROP SECURITY INTEGRATION IF EXISTS AGENTS_SN_OAUTH;        -- snowflake-oauth only
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS AGENTS_SN_EAI;
DROP USER IF EXISTS AGENTS_SN_SVC;            -- also drops its PATs
DROP COMPUTE POOL IF EXISTS AGENTS_SN_APP_POOL;
DROP DATABASE IF EXISTS AGENTS_SN_APP_DB;      -- image repo, secrets, network rule
DROP ROLE IF EXISTS AGENTS_SN_USER;
```

Keep the agent, its tools and any test users' network policy if other hosts use them. After a re-install (§ 4 steps 1 to 5),
`bash scripts/role-grants.sh replay --host servicenow -c <conn>` grants the saved privileges to the new `AGENTS_SN_USER`.

e2e stacks are different: `bash apps/servicenow/scripts/teardown.sh <mode> plan`, then `down --yes`. It removes only `E2E_`
objects and the e2e users on the instance, and refuses the shared install's names. The
[`servicenow-teardown`](../../skills/servicenow-teardown/SKILL.md) skill walks through both.

## 13. Conversational channels (roadmap)

This release embeds the chat in workspaces and portals only. Two ServiceNow conversational surfaces are not implemented:

- **Now Assist AI Agents over A2A or MCP** (Action Fabric). A Now Assist agent could call a Cortex agent as an external A2A agent or
  an MCP tool. It needs Zurich Patch 4 or later and a Now Assist Pro Plus or Enterprise Plus SKU, so a PDI cannot test it, and the
  Now Assist panel renders text, not the chat's charts, tables and citations.
- **Virtual Agent bot-to-bot** (Virtual Agent API). ServiceNow Virtual Agent could hand a conversation to a Cortex-backed bot, like
  the Slack and Teams bots in this repo. It is text-only as well.

Both would reuse the server's credential model (per-user tokens, no shared PAT in the browser). Track them as separate hosts.

## Appendix A. Security model

- **Credential custody.** The browser holds only the encrypted edge session (`X-Edge-Session`, a JWE under
  `EDGE_SESSION_SECRET`, issuer and salt `agents-embed-servicenow-edge`). It never holds `SPCS_PAT`, the user's Snowflake token or
  the signing key. The bridge page never sees the edge session; the SPA never sees the ServiceNow session.
- **Origin pinning.** The edge serves `/embed/*` with `frame-ancestors` from `ALLOWED_ORIGIN` and mints a session only for a
  same-origin call whose `parentOrigin` is on it; every proxied call rechecks the session's parent origin. The bridge page and the
  SPA each accept messages only from the other's window and exact origin. These checks keep other web pages out; a non-browser
  client can forge the headers, so they do not authenticate the caller (only the signed JWT does, in `external-oauth`).
- **User identity.** In `external-oauth`, every Cortex call runs as the Snowflake user whose `LOGIN_NAME` equals the claim
  (`x_<scope>.jwt_user_claim`), under the `scp` role only (`ANY_ROLE_MODE = DISABLE`). The JWT lives at most `jwt_ttl_s` (default
  300 s); the edge refuses more than 900 s and a reused `jti`. Anyone who can use the JWT provider or edit
  `SnowflakeAgentsService` can assert any user: restrict admin, `x_<scope>.admin` and keystore management. The claim is only as
  trustworthy as the `sys_user` column behind it: anyone who can write that column (the user on their own profile, `user_admin`)
  can become another Snowflake user. The default `user_name` is writable only by `user_admin` and admin; use `email` only when it
  is locked by an ACL or mastered by SSO, LDAP or SCIM.
- **Shared identity modes.** `pat` and `keypair-service` act as one Snowflake identity for every ServiceNow user; Snowflake grants,
  not ServiceNow ACLs, decide what the agent can read. The edge does not authenticate the caller in these modes (the Origin
  checks are not access control), so anyone who can reach the edge can use that identity: pilots only, behind Cloudflare Access,
  an IP allowlist or a private network ([§ 7](#7-auth-modes)).
- **Service PAT.** Minted with `ROLE_RESTRICTION = 'AGENTS_SN_USER'` and bound to `AGENTS_SN_INGRESS_POLICY`.
- **Write-back.** Default-deny in three layers, writes need a click, run through `GlideRecordSecure` as the user, and are logged
  to `x_<scope>_action_log`; `openUrl` allows https only and waits for a click that shows the link and its host.
- **Instance API.** Every Scripted REST route and the bridge page require `x_<scope>.user`; the properties and the action log need
  `x_<scope>.admin`.
- **Edge hardening.** Path canonicalization, a 404 on `/api/token`, body size caps, a fixed asset allowlist (`/embed/*` only),
  HSTS; `/oauth/*` exists only in `snowflake-oauth`; there is no bot path.

## Appendix B. e2e

Full detail: [`apps/servicenow/e2e/README.md`](../../apps/servicenow/e2e/README.md). The e2e suites are not part of `npm test`.

| Suite | Needs | Command (repo root) |
|---|---|---|
| `harness`, `edge-local` (PR) | Nothing live. The root script builds the harness first (`build:servicenow:harness`). | `npm run e2e:servicenow:pr` |
| `features-local-pat` | A user PAT; starts the server and Vite locally | `--project=features-local-pat` |
| `setup`, `features`, `live` | A deployed stack, a PDI with the scoped app and e2e users, `.env.test` | `npx playwright test -c apps/servicenow/e2e/playwright.config.ts --project=setup --project=live` |
| ATF | The scoped app on the instance; test execution and scheduled suites enabled (`--enable-atf` sets both on a test instance) | `bash apps/servicenow/scripts/run-atf.sh [--enable-atf]` |
| Deploy-use-teardown cycle | An overlay `.env.e2e.<mode>`, a PDI and a running Docker daemon | `bash apps/servicenow/e2e/run-cycle.sh <mode> --dry-run` |

The `live` specs cover the workspace record, the portal widget, every write-back kind (work note and comment in the activity
stream, an urgency update (priority is calculated from impact and urgency on ITSM incidents, so a direct write is overridden), an `incident_task` under the parent, navigation, the `openUrl` allowlist), refusals (a kind outside a
ceiling, a user without the role, an ACL-denied field, a foreign framing origin, an expired or replayed JWT) and each auth mode.
`run-cycle.sh` checks that the PDI is awake first and stops with instructions if it hibernates. In `external-oauth` each e2e
ServiceNow user needs a Snowflake user whose `LOGIN_NAME` is its email (the e2e `.env` sets `SERVICENOW_USER_CLAIM=email`), on a network policy that allows the SPCS NAT: see the
commented e2e section at the end of `bootstrap-snowflake.sql`. `setup` signs in fresh on every run, because a saved session idles
out in about 30 minutes. Last live run: Brazil PDI, 2026-12-07, `external-oauth` and `pat`, ATF 5/5.

Live suites touch shared resources; ask the owners first:

| Resource | Touched by |
|---|---|
| Snowflake account (service, secrets, PATs, integration) | `run-cycle.sh`, `deploy-*` scripts, `live` |
| Cloudflare account (Workers) | `run-cycle.sh`, `deploy-edge.sh`, `teardown.sh` |
| ServiceNow instance (scoped app, properties, keystore, e2e users, test incidents) | `deploy-sn.sh`, `setup-cert.sh`, `run-atf.sh`, `live`, `teardown.sh` |

Saved sessions in `apps/servicenow/e2e/.auth/` are gitignored. Never log, paste or commit a ServiceNow session cookie, the OAuth
client secret or a JWT.

## Appendix C. Environment reference

Each file is copied from its `.example`, is gitignored and should be `chmod 600`. Keep comments on their own line.

**`apps/servicenow/.env`** (install, every script):

| Key | Required | Notes |
|---|---|---|
| `SNOWFLAKE_ACCOUNT` | yes | Account identifier |
| `SERVICENOW_AUTH_MODE` | yes | `external-oauth` (default), `snowflake-oauth`, `keypair-service`, `pat` |
| `SERVICENOW_INSTANCE_URL` | yes | `https://<name>.service-now.com` |
| `SERVICENOW_SCOPE` | yes | Rendered scope, vendor prefix first, at most 18 characters |
| `SERVICENOW_OAUTH_CLIENT_ID`, `SERVICENOW_OAUTH_CLIENT_SECRET` | yes | Inbound OAuth client (client credentials) |
| `SERVICENOW_EDGE_URL` | yes | Edge https origin |
| `SPCS_BASE` | yes | Service ingress URL |
| `SPCS_PAT` | yes | `AGENTS_SN_SVC` PAT with `ROLE_RESTRICTION` |
| `ALLOWED_ORIGIN` | yes | Instance origin(s), comma-separated |
| `SERVICENOW_JWT_ISSUER`, `SERVICENOW_JWT_AUDIENCE` | external-oauth | Instance URL; hyphenated account URL |
| `SERVICENOW_USER_CLAIM` | no | `user_name` (default), `employee_number`, `email` (only if users cannot edit it) |
| `SNOWFLAKE_AGENTS_ROLE` | per-user modes | Default `AGENTS_SN_USER` |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI`, `OAUTH_ROLE` | snowflake-oauth | Snowflake OAuth client |
| `DEFAULT_AGENT_FQN` | yes | `DB.SCHEMA.AGENT` |
| `AGENT_ALLOW_LIST` | no | JSON array; empty = only the default |
| `SNOWFLAKE_PAT` | pat | Shared identity PAT |
| `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE` | keypair-service | Unencrypted PKCS#8 PEM |
| `NETWORK_MODE`, `SPCS_VPC_SERVICE_ID` | no | `public` (default), `hybrid`, `privatelink` |
| `EDGE_WORKER_NAME` | no | Default `agents-embed-servicenow` |
| `EDGE_SESSION_SECRET` | auto | `set-edge-secrets.sh` |
| `SERVICENOW_JWT_PUBLIC_KEY` | auto | `setup-cert.sh` |
| `SERVICENOW_SHARED_SECRET` | pat, keypair-service | 32+ characters |
| `SERVICENOW_FRAME_ANCESTORS` | no | Space-separated sources replacing `ALLOWED_ORIGIN` in `frame-ancestors` |

The commented Local development section adds `SERVICENOW_AUTH_MODE=local-pat`, `ALLOW_INSECURE_AUTH_MODE=1` and
`SERVICENOW_ALLOW_LOCALHOST_ORIGIN=1` (never on a deployed edge). The Self-hosted Node edge section adds `PORT` (8080),
`PUBLIC_ORIGIN`, `TRUSTED_PROXY_HOPS` (0..10) and `SERVICENOW_EDGE_STATIC_DIR`.

**`apps/servicenow/.env.test`** (live e2e): `SN_INSTANCE_URL`, `SN_ADMIN_USER`, `SN_ADMIN_PASSWORD`, `SN_AGENT_USER` and
`SN_AGENT_PASSWORD` (itil plus `x_<scope>.user`), `SN_EMPLOYEE_USER` and `SN_EMPLOYEE_PASSWORD`, `SN_NOACCESS_USER` and
`SN_NOACCESS_PASSWORD` (no app role), `SN_WORKSPACE_RECORD_URL`, `SN_PORTAL_URL`, and the `E2E_JUDGE_*` keys.

**Container settings** (in `apps/servicenow/service_spec.yml` or the `CONFIG` secrets, not `.env`):

| Setting | Notes |
|---|---|
| `SERVICENOW_ALLOW_WRITEBACK` | Server ceiling switch; unset means off |
| `SERVICENOW_WRITEBACK_KINDS` | Ceiling kinds; unknown kinds are dropped; empty with the switch on = all seven |
| `SERVICENOW_ALLOW_RECORD_CONTEXT` | `"true"` by default; `"false"` publishes no-context in `/api/config` |
| `SERVICENOW_ALLOW_KEYPAIR` | `"1"` required for `keypair-service` |
| `AGENT_ALLOW_LIST`, `DEFAULT_AGENT_FQN`, `ALLOWED_ORIGINS`, `SERVICENOW_SHARED_SECRET`, `SNOWFLAKE_PAT` | secrets, written by `fill-secrets.sh` |

**Instance properties** (`x_<scope>.*`, System Properties, `x_<scope>.admin`): `edge_url`, `auth_mode`, `default_agent`,
`allow_record_context`, `allow_writeback`, `writeback_kinds`, `updatable_fields`, `create_tables`, `jwt_provider`,
`jwt_user_claim`, `jwt_ttl_s`, `jwt_issuer`, `snowflake_account_url`, `snowflake_role`.
