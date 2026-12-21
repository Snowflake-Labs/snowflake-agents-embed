# Agents Embed authentication

How Snowflake Agents Embed decides who may use the chat, and which Snowflake user Cortex runs as, in each host: Microsoft Teams, Tableau, Power BI, Sigma Computing, Salesforce, Slack, ServiceNow, Jira, SAP and the Web SDK.

This page is for security reviewers and operators. It states the modes, settings, headers and lifetimes. Install steps are in [install-guide.md](install-guide.md) and the per-host guides: [Teams](teams/README.md), [Tableau](tableau/README.md), [Power BI](powerbi/README.md), [Sigma](sigma/README.md), [Salesforce](salesforce/README.md), [Slack](slack/README.md), [ServiceNow](servicenow/README.md), [Jira](jira/README.md), [SAP](sap/README.md), [Web SDK](web-sdk/README.md).

The page has a shared model, a cross-host matrix, then one section per host built from the same template. To add a host, see [Adding a host to this page](#adding-a-host-to-this-page).

## Two questions every request answers

1. **May this caller use the chat?** The host gate: Teams SSO, a Tableau sign-in or origin check, a Power BI Entra token or shared secret, a Sigma sign-in popup or origin check, a Salesforce-signed JWT, a Slack request signature plus a Sign in with Slack account link, a ServiceNow-signed JWT or sign-in popup, a Forge Invocation Token from an allowed Jira installation, an RS256 JWT signed by the SAP system's `ZSFAGT` key, or a Web SDK embedder JWT or IdP token from an allowed page origin.
2. **Which Snowflake user does Cortex run as?** Either the signed-in person (an OAuth token for their own Snowflake user) or one shared service user (a PAT or key-pair JWT).

Answering (1) never answers (2). In a service mode every Cortex call, role and thread belongs to one Snowflake user, whatever the host says about the caller. For per-user RBAC and audit in Snowflake, use a per-user mode. Where the host gate is only an origin check (the service modes of Tableau, Sigma, Salesforce, ServiceNow, SAP and the Web SDK), it is not an access control at all: anyone who can reach the edge can use the service identity. See [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user).

---

## Shared model (all hosts)

### Topology

Every host puts an edge in front of the SPCS service. The edge is a Cloudflare Worker or the self-hosted Node edge. The browser never calls SPCS directly in a production mode.

```mermaid
flowchart LR
  User[End user]
  Client[Host client: Teams tab or bot, Tableau extension, Power BI visual, Sigma plugin, Salesforce LWC, Slack app, ServiceNow bridge page, Jira Forge app, SAP Fiori plugin, Web SDK page]
  IdP[Identity provider: Entra ID or Snowflake OAuth]
  Edge[Edge: Cloudflare Worker or Node]
  Srv[SPCS service]
  Cortex[Cortex Agents]
  User --> Client
  Client -- sign in --> IdP
  Client -- X-Edge-Session --> Edge
  Edge -- SPCS_PAT plus user token --> Srv
  Srv -- user token or service credential --> Cortex
```

### Edge session

- The browser holds `X-Edge-Session`, an encrypted JWE (`dir`, A256GCM). It cannot read or change the token inside.
- The key is derived with HKDF-SHA256 from `EDGE_SESSION_SECRET`, which must be at least 32 bytes.
- Each host uses its own issuer and HKDF salt (`agents-embed-teams-edge`, `agents-embed-tableau-edge`, `agents-embed-powerbi-edge`, `agents-embed-sigma-edge`, `agents-embed-salesforce-edge`, `agents-embed-slack-edge`, `agents-embed-servicenow-edge`, `agents-embed-jira-edge`, `agents-embed-sap-edge`, `agents-embed-web-sdk-edge`, `agents-embed-powerbi-gateway` for Power BI gateway sessions, `agents-embed-sap-edge-handoff` for SAP Work Zone handoffs, `agents-embed-teams-link`, `agents-embed-teams-link-code` and `agents-embed-teams-bot-link` for Teams bot links, and `agents-embed-slack-spa-code` and `agents-embed-slack-link` for Slack SPA codes and account links). A session minted for one host or flow does not open on another.
- A session that carries a user token lives `max(1, min(3600, expires_in - 30))` seconds, where `expires_in` is the upstream token's lifetime. It always expires before the token inside it. Tableau service-mode sessions last 3600 s.
- Sessions cannot be revoked one at a time. Rotating `EDGE_SESSION_SECRET` invalidates every session for that edge.

### Ingress PAT

- The edge holds `SPCS_PAT` and sends it to SPCS as `Authorization: Snowflake Token="..."`. It identifies the edge to the SPCS ingress. It is not the identity Cortex runs as when a user token is present.
- Each host has its own service user: `AGENTS_TEAMS_SVC`, `AGENTS_TABLEAU_SVC`, `AGENTS_POWERBI_SVC`, `AGENTS_SIGMA_SVC`, `AGENTS_SFDC_SVC`, `AGENTS_SLACK_SVC`, `AGENTS_SN_SVC`, `AGENTS_JIRA_SVC`, `AGENTS_SAP_SVC`, `AGENTS_WEBSDK_SVC` (`TYPE = SERVICE`).
- Mint the PAT with `ROLE_RESTRICTION` and keep the user's network policy restricted to the edge's egress (or private endpoints).

### Header hygiene at the edge

- The edge strips `X-User-Access-Token`, `X-Agents-Session`, `X-Link-Code` and `X-Bot-Auth` from browser requests, then sets the trusted values itself. A browser cannot inject a user token.
- It forwards only `content-type`, `accept`, `accept-language` and `x-request-id`, and adds `X-Agents-Client-Ip`.
- The edge canonicalizes the path and returns 404 for the `/api/token` prefix. An upstream redirect becomes 502. Request bodies are size-capped, and token endpoints are rate-limited.

### Credential resolution in the container

The edge forwards the user's credential as `X-User-Access-Token`. The container calls Snowflake with one of three token types:

| Token type                  | When                                                         |
| --------------------------- | ------------------------------------------------------------ |
| `OAUTH`                     | A forwarded per-user OAuth token (Entra or Snowflake OAuth)  |
| `PROGRAMMATIC_ACCESS_TOKEN` | A service mode or dev mode using a PAT                       |
| `KEYPAIR_JWT`               | `keypair-service` (any host), signed per request in the container |

Per-user modes have no fallback. If the user token is missing the container returns 401; it does not substitute a service PAT. The only opt-in fallback is Tableau's `TABLEAU_ALLOW_PAT_FALLBACK`.

### Entra token validation (Teams and Power BI)

Before any On-Behalf-Of (OBO) call, the Entra token from the host client must pass all of these checks:

- RS256 signature against the tenant's JWKS, and a v1 or v2 issuer for `AZURE_TENANT_ID`.
- `aud` is `OBO_CLIENT_ID` or `ENTRA_AUDIENCE_URI`.
- Issued at most 2 hours ago.
- `scp` contains `access_as_user` (override with `ENTRA_REQUIRED_SCOPE`).
- `azp` is in `ENTRA_ALLOWED_CLIENT_IDS`. The default is the two Microsoft Teams client IDs, so a Power BI edge must set this to the Power BI client IDs.

### Identity mapping

- Entra tokens reach Snowflake through an External OAuth integration that maps the `upn` claim to `LOGIN_NAME` only.
- Tableau `snowflake-oauth` uses a Snowflake OAuth (`OAUTH_CLIENT = CUSTOM`) integration, so the user signs in to Snowflake directly.
- Agents Embed never creates Snowflake users. Each person must already exist with a matching login name.

### Insecure-mode guards

- Dev modes that put a PAT or raw token near the browser are refused when `NODE_ENV=production` or the server binds to a non-loopback address, unless `ALLOW_INSECURE_AUTH_MODE=1` (CI smoke tests only).
- The Power BI server checks `NODE_ENV` only; it has no loopback-bind check.

### Host mode caveat

With `SNOWFLAKE_HOST_MODE=internal` the container calls Snowflake on the internal host, and forwarded user OAuth tokens fail with error 395090. Per-user modes need the `account` host mode.

### Service modes: anyone who reaches the edge is the service user

In the shared-identity modes (`pat`, `keypair-service` and `local-pat` on Tableau, Sigma, Salesforce, ServiceNow, SAP and the Web SDK), `POST /session/service` checks only request headers and body fields: `Origin`, `Sec-Fetch-Site` and, where the host has one, `parentOrigin`. A browser page cannot forge those, but curl or any script can, and the allowed origins are public (the edge publishes them in CSP `frame-ancestors`). So anyone on the internet who can reach the edge can mint a session and run the agents as the service user, with that user's data access and the account's credits. This holds even when the host page itself needs a login. Pinning a session to an origin is a CSRF and framing defence. It is not an access control.

The gate each host has in its shared-identity modes:

| Host       | What stands between the internet and the service user |
| ---------- | ------------------------------------------------------ |
| Tableau    | Nothing beyond the origin check |
| Sigma      | Nothing beyond the origin check |
| Salesforce | Nothing beyond the origin check |
| ServiceNow | Nothing beyond the origin check |
| SAP        | Nothing beyond the origin check |
| Web SDK    | Nothing beyond the origin check |
| Power BI `shared-secret` | The shared secret, which ships inside the `.pbiviz`; anyone with the visual file has it |
| Slack      | The Slack request signature (bot) and Sign in with Slack restricted to `SLACK_TEAM_ID` (SPA): any member of the workspace |
| Jira       | A Forge Invocation Token from an installation in `JIRA_ALLOWED_INSTALLATIONS`: any user of that Jira site who can open the app |

If you run a shared-identity mode outside a closed pilot, put the edge behind a gate you control:

- Cloudflare Access (or another identity-aware proxy) in front of the Worker, for hosts whose browser calls carry the user's IdP cookie.
- An IP allowlist (a Cloudflare WAF rule, or the Node edge behind a firewall) limited to your corporate egress.
- A private network: the Node edge inside the customer network, not on the internet.
- A gate the host provides, where it has one (Jira's FIT, Slack's signature and sign-in).

Keep the service user's role read-only and narrow whatever gate you choose. Shared-identity modes give no per-user Snowflake identity or audit.

### Thread history in shared-identity modes

In a shared-identity mode every end user's conversations are Cortex threads owned by the one service user. The server does not scope `/api/threads` (list, search, read, delete) per end user. The SPA's `perUserHistory: false` only hides the history panel. Anyone holding an edge session (which, as above, may be anyone who reaches the edge) can list, read and delete every other user's questions and answers, including the query results returned to them. The Jira JSM portal is the exception: its portal guard scopes threads per customer. Treat everything a user asks in a shared-identity mode as visible to every other user of that deployment.

### Write-back actions

Hosts with write-back (Tableau, Sigma, Power BI, Salesforce, Slack, ServiceNow, Jira, SAP, Web SDK) render agent fences as action chips. An action whose kind the host auto-applies runs without a click only in an answer that streamed in the current page session, once per answer and fence, and for at most three fences per answer. A fence in a thread reopened from history, a forked branch or a refreshed thread waits for Confirm, and a fence in the model's reasoning text is shown as plain code and never runs. Tableau's own chip follows the same rules: in history it shows Confirm and Cancel.

### The two PATs

Two PATs appear in this product. Do not treat them as interchangeable.

| PAT                                   | Held by       | Authenticates                                                                        |
| ------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| Ingress PAT (`SPCS_PAT`)              | Edge          | The edge-to-SPCS hop. Also lets the Tableau edge call the broker's `/oauth/poll`.     |
| Service PAT (`SNOWFLAKE_PAT`)         | SPCS container | Cortex calls in a service or dev mode. Unused in per-user modes.                     |

In the Teams install the two hold the same value, owned by `AGENTS_TEAMS_SVC`. In per-user modes the container ignores `SNOWFLAKE_PAT` (the Teams Path A spec does not set it).

---

## Cross-host matrix

"Prod" means the mode is intended for customer production. "Browser holds" is what the host client can read.

| Host     | Mode                         | Setting                                               | Prod      | Cortex runs as                | Browser holds                      | User credential lifetime          |
| -------- | ---------------------------- | ----------------------------------------------------- | --------- | ----------------------------- | ---------------------------------- | --------------------------------- |
| Teams    | `production` (tab)           | `TEAMS_AUTH_MODE`                                     | Yes       | Signed-in Entra user (OBO)    | Edge session                       | Entra `expires_in`                |
| Teams    | `production` (bot)           | `TEAMS_AUTH_MODE`                                     | Yes       | Linked Entra user (OBO)       | Nothing (bot channel)              | Link 90 days, token refreshed     |
| Teams    | `local-oauth`                | `TEAMS_AUTH_MODE`                                     | Dev       | Signed-in Entra user (OBO)    | Raw Snowflake OAuth token          | Entra `expires_in`                |
| Teams    | `local-pat`                  | `TEAMS_AUTH_MODE`                                     | Dev       | PAT owner                     | PAT (in the bundle)                | Until the PAT expires             |
| Tableau  | `snowflake-oauth` (default)  | `TABLEAU_AUTH_MODE`                                   | Yes       | Signed-in Snowflake user      | Edge session (plus sid)            | Broker session 12 h max           |
| Tableau  | `external-oauth`             | `TABLEAU_AUTH_MODE`                                   | Yes       | Signed-in Entra user          | Edge session (plus sid)            | Broker session 12 h max           |
| Tableau  | `keypair-service`            | `TABLEAU_AUTH_MODE` + `TABLEAU_ALLOW_KEYPAIR=1`       | Pilot     | `SNOWFLAKE_USER` (shared)     | Edge session (origin check only)   | Edge session 1 h                  |
| Tableau  | `pat`                        | `TABLEAU_AUTH_MODE`                                   | Pilot     | PAT owner (shared)            | Edge session (origin check only)   | Edge session 1 h                  |
| Tableau  | `local-pat`                  | `TABLEAU_AUTH_MODE`                                   | Dev       | PAT owner                     | Edge session (origin check only)   | Edge session 1 h                  |
| Power BI | `gateway` (org store opt-in) | Visual mode `gateway`, server `entra-sso`             | Yes       | Signed-in Entra user          | Gateway edge session               | Entra `expires_in`                |
| Power BI | `entra-sso` (recommended)    | Visual mode `entra-sso`, server `entra-sso`           | Yes (AppSource) | Signed-in Entra user (OBO) | Edge session                    | Entra `expires_in`                |
| Power BI | `shared-secret`              | Visual mode `shared-secret`, server `pat`             | Pilot     | `AGENTS_POWERBI_SVC` (shared) | Shared secret (in the bundle)      | Until the secret is rotated       |
| Power BI | `local-pat`                  | Server `local-pat`                                    | Dev       | PAT owner                     | Shared secret                      | Until the PAT expires             |
| Sigma    | `snowflake-oauth` (default)  | `SIGMA_AUTH_MODE`                                     | Yes       | Signed-in Snowflake user      | Edge session (plus sid)            | Edge session at most 1 h          |
| Sigma    | `external-oauth`             | `SIGMA_AUTH_MODE`                                     | Yes       | Signed-in Entra user          | Edge session (plus sid)            | Edge session at most 1 h          |
| Sigma    | `keypair-service`            | `SIGMA_AUTH_MODE` + `SIGMA_ALLOW_KEYPAIR=1`           | Pilot     | `SNOWFLAKE_USER` (shared)     | Edge session (origin check only)   | Edge session 1 h                  |
| Sigma    | `pat`                        | `SIGMA_AUTH_MODE`                                     | Pilot     | PAT owner (shared)            | Edge session (origin check only)   | Edge session 1 h                  |
| Sigma    | `local-pat`                  | `SIGMA_AUTH_MODE`                                     | Dev       | PAT owner                     | Edge session (origin check only)   | Edge session 1 h                  |
| Salesforce | `external-oauth`           | Server `external-oauth`                               | Yes       | Signed-in Salesforce user     | Apex-signed JWT, then edge session | `Jwt_Ttl_Seconds__c` (900 s default, 60 to 3600) |
| Salesforce | `keypair-service`, `pat`   | Server same name; `SALESFORCE_ALLOW_KEYPAIR=1` for keypair | Pilot | `AGENTS_SFDC_SVC` or PAT owner (shared) | Edge session (origin check only) | At most 1 h |
| Salesforce | `local-pat`                | Server `local-pat`                                    | Dev       | PAT owner                     | Edge session (origin check only)   | Until the PAT expires             |
| Slack    | `snowflake-oauth` (default)  | `SLACK_AUTH_MODE`                                     | Yes       | Linked Snowflake user         | Edge session (SPA) or nothing (bot) | Link 90 days, token refreshed    |
| Slack    | `external-oauth`             | `SLACK_AUTH_MODE`                                     | Yes       | Linked Entra user             | Edge session (SPA) or nothing (bot) | Link 90 days, token refreshed    |
| Slack    | `keypair-service`            | `SLACK_AUTH_MODE` + `SLACK_ALLOW_KEYPAIR=1`           | Pilot     | `SNOWFLAKE_USER` (shared)     | Edge session (SPA, after Sign in with Slack) | Edge session 1 h        |
| Slack    | `pat`                        | `SLACK_AUTH_MODE`                                     | Pilot     | PAT owner (shared)            | Edge session (SPA, after Sign in with Slack) | Edge session 1 h        |
| Slack    | `local-pat`                  | `SLACK_AUTH_MODE` (Socket Mode `SLACK_TRANSPORT=socket` is dev only too) | Dev | PAT owner | Edge session (SPA)                | Until the PAT expires             |
| ServiceNow | `external-oauth` (default) | `SERVICENOW_AUTH_MODE`                               | Yes       | User whose `LOGIN_NAME` is the JWT `sub` | Instance-signed JWT, then edge session | `x_<scope>.jwt_ttl_s` (300 s default, 60 to 900) |
| ServiceNow | `snowflake-oauth`          | `SERVICENOW_AUTH_MODE`                               | Yes       | Signed-in Snowflake user      | Edge session (plus sid)            | Edge session at most 1 h          |
| ServiceNow | `keypair-service`, `pat`   | `SERVICENOW_AUTH_MODE`; `SERVICENOW_ALLOW_KEYPAIR=1` for keypair | Pilot | `SNOWFLAKE_USER` or PAT owner (shared) | Edge session (origin check only) | Edge session 1 h          |
| ServiceNow | `local-pat`                | Server `local-pat`                                    | Dev       | PAT owner                     | Edge session (origin check only)   | Until the PAT expires             |
| SAP | `external-oauth` (default) | `SAP_AUTH_MODE` | Yes | User mapped by `SAP_USER_MAP` (or the email with `SAP_MAP_EMAIL=1`) | ABAP-signed JWT (2 min), re-issued by the edge, then edge session | Edge session at most 10 min |
| SAP | `keypair-service`, `pat` | `SAP_AUTH_MODE`; `SAP_ALLOW_KEYPAIR=1` for keypair | Pilot | `SNOWFLAKE_USER` or PAT owner (shared) | Edge session (origin check only) | Edge session 1 h |
| SAP | `local-pat` | Server `local-pat` | Dev | PAT owner | Edge session (origin check only) | Until the PAT expires |
| Jira     | `external-oauth` (default)   | `JIRA_AUTH_MODE` on the edge and server               | Yes       | User whose `LOGIN_NAME` is their Jira email (or `JIRA_USER_MAP`) | FIT, then edge-signed JWT in an edge session | Edge JWT 600 s; session at most 570 s |
| Jira     | `keypair-service`, `pat`     | `JIRA_AUTH_MODE`; `JIRA_ALLOW_KEYPAIR=1` for keypair  | Pilot     | Service user or PAT owner (shared) | FIT, then an account-bound edge session | Edge session 1 h               |
| Jira     | `local-pat`                  | Server `local-pat`                                    | Dev       | PAT owner                     | FIT, then an account-bound edge session | Until the PAT expires          |
| Jira     | JSM portal (`JIRA_PORTAL_AUTH_MODE=keypair-service`) | Edge and server | Pilot | `JIRA_PORTAL_SNOWFLAKE_USER` (shared, threads scoped per customer) | FIT, then a portal edge session | Edge session 1 h |
| Web SDK  | `embedder-jwt`               | `WEB_SDK_AUTH_MODE`                                   | Yes       | User named by the JWT `sub`   | Embedder JWT, then edge session    | `WEB_SDK_JWT_MAX_TTL_S` (900 s default, 3600 max) |
| Web SDK  | `oidc`                       | `WEB_SDK_AUTH_MODE`                                   | Yes       | User named by the IdP token   | IdP access token, then edge session | IdP `exp`                        |
| Web SDK  | `keypair-service`, `pat`     | `WEB_SDK_AUTH_MODE`; `WEB_SDK_ALLOW_KEYPAIR=1` for keypair | Pilot | `AGENTS_WEBSDK_SVC` or PAT owner (shared) | Edge session (origin check only) | Edge session 1 h          |
| Web SDK  | `local-pat`                  | Server `local-pat`                                    | Dev       | PAT owner                     | Edge session (origin check only)   | Until the PAT expires             |

"Edge session (origin check only)" means the session is minted for any caller that sends an allowed `Origin`, which a non-browser client can forge; see [Service modes: anyone who reaches the edge is the service user](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). Where the browser holds a signed JWT (Salesforce and ServiceNow `external-oauth`, Web SDK `embedder-jwt`) or an IdP access token (Web SDK `oidc`), that token passes through browser JavaScript and Snowflake External OAuth accepts it directly until it expires, so it is a Snowflake credential for its lifetime, not only an input to the edge.

Per-user chat history follows identity: it is on for Teams except `local-pat`, Tableau `snowflake-oauth` and `external-oauth`, Power BI `entra-sso`, Sigma `snowflake-oauth` and `external-oauth`, Salesforce `external-oauth`, Slack `snowflake-oauth` and `external-oauth`, ServiceNow `external-oauth` and `snowflake-oauth`, SAP `external-oauth`, Jira `external-oauth` (the JSM portal keeps each customer's threads separate under its shared identity), and Web SDK `embedder-jwt` and `oidc`.

---

## Microsoft Teams

The edge serves the tab, exchanges tokens, proxies `/api/*` and receives the Azure Bot messaging endpoint. The SPCS service talks to Cortex. Integration: `CORTEX_TEAMS_OAUTH` (`TYPE = EXTERNAL_OAUTH`, Azure, `upn` to `LOGIN_NAME`).

### Modes

`TEAMS_AUTH_MODE` (falls back to `AUTH_MODE`) has no default. The server refuses to start without it.

| Mode          | Prod | Who does OBO | Browser holds             | Guard                                      |
| ------------- | ---- | ------------ | ------------------------- | ------------------------------------------ |
| `production`  | Yes  | Edge         | Edge session only         | `ALLOWED_ORIGINS` required                 |
| `local-oauth` | Dev  | Container    | Raw Snowflake OAuth token | Insecure-mode guard                        |
| `local-pat`   | Dev  | None         | PAT                       | Insecure-mode guard, `ALLOW_LOCAL_PAT_BUILD` |

### Default production flow (tab)

```mermaid
sequenceDiagram
  participant Tab as Teams tab
  participant Teams as Teams client
  participant Edge
  participant Entra as Entra ID
  participant SPCS
  participant SF as Snowflake Cortex
  Tab->>Teams: getAuthToken
  Teams-->>Tab: Entra token (aud = OBO app)
  Tab->>Edge: POST /token/exchange
  Edge->>Edge: validate Entra token
  Edge->>Entra: OBO for Snowflake scope
  Entra-->>Edge: Snowflake access token
  Edge-->>Tab: edgeSession, expiresIn
  Tab->>Edge: /api/* with X-Edge-Session
  Edge->>SPCS: SPCS_PAT plus X-User-Access-Token
  SPCS->>SF: OAUTH token for the user
```

1. The tab asks Teams for an Entra token. If the edge reports the token expired, the tab retries interactively.
2. `POST /token/exchange` validates the token (see [Entra token validation](#entra-token-validation-teams-and-power-bi)) and runs OBO. The response is only `{edgeSession, expiresIn}`; the Snowflake token never reaches the browser.
3. On `/api/*` the edge requires an allowed `Origin` and a valid edge session, then attaches `SPCS_PAT` and the user's token.
4. In production the container has no token route. It returns 401 if `X-User-Access-Token` is missing.

**Role.** The OBO scope is `api://<SNOWFLAKE_ENTRA_APP_ID>/session:role:<SNOWFLAKE_OAUTH_ROLE>` (the role as written in `.env`; Entra scope values are case-sensitive, so the exposed scope must match) when `SNOWFLAKE_OAUTH_ROLE` is set, or `session:role-any` when it is blank. Pair `session:role-any` with `EXTERNAL_OAUTH_ANY_ROLE_MODE = 'ENABLE'`; with a fixed role, `DISABLE` is the tighter choice. Path B (Native App) and Path A (`bootstrap-dev-spcs.sql`, `fill-dev-secrets.sh`) both set `EXTERNAL_OAUTH_BLOCKED_ROLES_LIST` to ACCOUNTADMIN, ORGADMIN, SECURITYADMIN and SYSADMIN on the integration. With `SNOWFLAKE_OAUTH_ROLE` set, Path A instead sets `EXTERNAL_OAUTH_ALLOWED_ROLES_LIST` to that role and empties the blocked list: Snowflake refuses both lists on one integration (error 003521), and the allowed list already excludes the admin roles. Cortex REST calls carry no role, so each user's `DEFAULT_ROLE` must be the pinned role (Snowflake error 390317 otherwise).

### Other modes: the bot

The bot runs Cortex as the linked user. It never falls back to a PAT in production.

- **Inbound JWT.** The edge verifies the Bot Connector Bearer JWT in every topology: JWKS from `login.botframework.com`, issuer `https://api.botframework.com`, `aud` = `BOT_APP_ID`, and the `serviceurl` claim must match the activity. The container verifies it again with the Bot Framework adapter.
- **Linking.** An unlinked user gets a sign-in card with a link code (single use, 10 minutes). The tab sends it to `/token/link`, which requires the code's tenant and object IDs to match the signed-in user, then runs OBO with `offline_access`. A refresh token is required.
- **Storage.** The link (refresh token) is sealed with a key derived by HKDF from `BOT_LINK_SECRET` and kept 90 days in Workers KV or, on the Node edge, SQLite. Records sealed with the earlier SHA-256 key are still read until 2027-01-10, then re-sealed.
- **Use.** The edge reuses a cached access token until 120 s before expiry, then refreshes. A transient refresh failure returns 503 with `Retry-After: 5`; a permanent one deletes the link and the user is asked to sign in again. Typing `sign out` removes the link.

### Dev modes

- `local-oauth`: the container's `/api/token/exchange` runs OBO itself and returns the raw Snowflake token to the caller. The tab has no dedicated path for this mode.
- `local-pat`: `VITE_SNOWFLAKE_PAT` is baked into the tab bundle (needs `ALLOW_LOCAL_PAT_BUILD`). The tab sends it as `X-Snowflake-Pat` to `/api/token/exchange`, which accepts it only from a loopback peer and returns `{snowflakeToken, expiresIn: 300}`. The bot uses the container's `SNOWFLAKE_PAT`. No Entra check.

### Token and session lifetimes

- Snowflake access token: Entra `expires_in`, typically 60 to 90 minutes.
- Edge session: `min(3600, expires_in - 30)` seconds.
- The tab re-mints at `expiresIn - 60` seconds with plus or minus 20% jitter (30 s minimum), about 90 s before the token expires. Users see no prompt while Teams can still issue an Entra token silently.
- Bot link: 90 days; access tokens refreshed as above.
- Ingress PAT: 90-day expiry when minted by the install scripts.

### Network modes

`NETWORK_MODE` (`public` default, `hybrid`, `privatelink`) changes the path, not the identities above.

- `public`: the edge reaches the public SPCS ingress.
- `hybrid`: public ingress; Snowflake logins are restricted to private connectivity and the compute pool.
- `privatelink`: the Worker reaches the private ingress through the `SPCS_VPC` Workers VPC binding and fails closed if it is missing. The ingress-PAT user's network policy is limited to your private endpoint IDs, but in testing it did not refuse internet use ([PL9](private-connectivity.md#pl9-the-pat-still-works-from-the-internet)); keep the Cloudflare-IP policy as the working control.
- Path A keeps the `account` host mode unless `SPCS_HOST_MODE=internal` is set. See [Private connectivity](private-connectivity.md).

### Known limitations

- The `privatelink` edge path is validated on AWS, Azure and GCP; the Native App path and the Node edge are untested in it. See [Private connectivity](private-connectivity.md).
- Path B in `hybrid` or `privatelink` uses an internal Snowflake host, which breaks forwarded user tokens (error 395090). See [Host mode caveat](#host-mode-caveat).
- The Node edge's bot-link store is a single SQLite replica. Back it up; links are lost with it.
- Edge sessions and bot links cannot be revoked per user except by deleting the link or rotating the secret.

---

## Tableau

The dashboard extension runs in a third-party iframe and gets no identity token from Tableau, so it signs in separately or runs as a service user. Integrations: `AGENTS_TABLEAU_OAUTH` (Snowflake OAuth, `OAUTH_CLIENT = CUSTOM`) and, for `external-oauth`, an Entra External OAuth integration (see [tableau-install.md](tableau/tableau-install.md)).

### Modes

`TABLEAU_AUTH_MODE` is required. The container runs with `NODE_ENV=production`.

| Mode               | Prod  | Cortex runs as            | Requires                                                                     |
| ------------------ | ----- | ------------------------- | ---------------------------------------------------------------------------- |
| `snowflake-oauth`  | Yes   | Signed-in Snowflake user  | `AGENTS_TABLEAU_OAUTH`, OAuth client ID and secret                           |
| `external-oauth`   | Yes   | Signed-in Entra user      | Entra app, External OAuth integration with a network policy, Entra egress    |
| `keypair-service`  | Pilot | `SNOWFLAKE_USER` (shared) | `TABLEAU_ALLOW_KEYPAIR=1`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY`, shared secret |
| `pat`              | Pilot | PAT owner (shared)        | `SNOWFLAKE_PAT`, insecure-mode guard                                         |
| `local-pat`        | Dev   | PAT owner                 | `SNOWFLAKE_PAT`, insecure-mode guard                                         |

### Default production flow (`snowflake-oauth`)

```mermaid
sequenceDiagram
  participant Ext as Tableau extension
  participant Pop as Sign-in popup
  participant Edge
  participant Broker as SPCS broker
  participant SF as Snowflake
  Ext->>Ext: random sid, handle = sha256(sid)
  Ext->>Broker: POST /oauth/init (handle)
  Broker-->>Ext: one-use ticket
  Ext->>Pop: open /oauth/start (ticket)
  Pop->>Broker: start, sets bind cookie
  Broker->>SF: authorize, PKCE S256
  SF-->>Broker: callback with code
  Broker->>SF: code for access and refresh tokens
  Broker-->>Pop: completion page (one-time code)
  Pop->>Ext: postMessage(code), pinned to the edge origin
  Ext->>Edge: POST /session/oauth (sid, code)
  Edge->>Broker: /oauth/poll with SPCS_PAT
  Edge-->>Ext: X-Edge-Session
  Ext->>Edge: /api/* with X-Edge-Session
  Edge->>Broker: SPCS_PAT plus sid as X-User-Access-Token
  Broker->>SF: OAUTH token mapped from sid
```

1. The extension generates a 32-byte sid, keeps it in `sessionStorage`, and registers only `sha256(sid)` at `POST /oauth/init`, which returns a one-use ticket.
2. The `/oauth/start` popup sets the `agents_oauth_bind` cookie (10 minutes) and runs PKCE (S256) with the ticket as `state`. The callback requires that cookie and a refresh token; without a refresh token it returns 502.
3. The callback page (script `GET /oauth/complete.js`) posts a one-time completion code to the extension with `postMessage`, pinned to the edge origin. The broker holds the sign-in until `/oauth/poll` receives both the sid and that code, so a sign-in link phished to another user cannot complete the attacker's session. The code lasts 120 s and is single use; any attempt, right or wrong, uses it up. `POST /session/oauth {sid, code}` on the edge calls the broker's `/oauth/poll` with `SPCS_PAT` and mints an edge session carrying the sid.
4. On `/api/*` the edge opens the session and forwards the sid as `X-User-Access-Token`. The broker maps it to the user's access token; the access token never reaches the browser.
5. Before expiry the extension calls `/oauth/refresh`, then `/session/oauth` again.

The scope is `refresh_token session:role:<OAUTH_ROLE>`, or `session:role-any` when no role is set. Keep `BLOCKED_ROLES_LIST` on the integration.

### Other modes

- **`external-oauth`.** Same popup, sid and broker flow as above, but the broker runs an Entra PKCE sign-in instead of Snowflake OAuth. The server validates the token (JWKS, RS256, v2 or `sts.windows.net` issuer, audience) and takes the user from `upn`, then `preferred_username`, then `email`. That value must match the Tableau user (`TableauServerUsername`, case-insensitive) or the request gets 403. Here the Tableau username is security-relevant.
- **Service modes (`keypair-service`, `pat`).** The extension calls `POST /session/service`, which mints an edge session pinned to the caller's `Origin` header for 3600 s (409 in OAuth modes). The origin check is not an access control: any non-browser client can send an allowed `Origin`, so anyone who can reach the edge can mint this session and run as the service user, and read every user's threads. Gate the edge itself; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). The edge then sends `TABLEAU_SHARED_SECRET` (at least 32 characters) as `X-Agents-Session`; only the edge holds it. The container requires it before using `SNOWFLAKE_PAT` or minting a key-pair JWT. If the secret is unset, the container check passes, so set it. `keypair-service` signs a JWT per request (3600 s) as `SNOWFLAKE_USER`. `TableauServerUsername` is prompt metadata only and does not reach the Snowflake audit trail.
- **PAT fallback.** OAuth modes fall back to `SNOWFLAKE_PAT` only when `TABLEAU_ALLOW_PAT_FALLBACK` is set. Leave it off in production.
- **`TABLEAU_EDGE_SESSION`.** `optional` (default) still accepts a legacy SPA that sends the sid itself, and allows a direct mode with no edge. `required` accepts only edge sessions. Use `required` in production.
- **Origins.** The server allows `ALLOWED_ORIGIN` only. The edge also allows its own origin, OAuth GET navigations (including `GET /oauth/complete.js`), localhost when `TABLEAU_ALLOW_LOCALHOST_ORIGIN=1`, and a `null` Origin only for `GET /api/config` and same-origin reads.
- **Write-back.** Uses no Snowflake credential; it runs through the Tableau Extensions API in the user's Tableau session. `TABLEAU_ALLOW_WRITEBACK` defaults to off, but once it is on all four kinds are allowed unless the admin ceiling narrows them. The shipped `service_spec.yml` turns it on. The effective set is the admin ceiling intersected with the author's settings. Allowed actions auto-run once, only in an answer streamed in the current session (at most three per answer); actions in history show Confirm, and actions in reasoning text never run.

### Dev modes

`local-pat` runs Cortex as the PAT owner and is subject to the insecure-mode guard. In both PAT modes the container treats a non-JWT forwarded `X-User-Access-Token` as a PAT and rejects a JWT-shaped one with 401.

### Token and session lifetimes

- Pending sign-in: 10 minutes (bind cookie and broker record).
- Completion code: 120 s, single use.
- Broker session: 12 hours absolute; refresh does not extend it. Limits: 512 pending sign-ins, 2048 sessions. A full pending table refuses new sign-ins rather than evicting pending ones, and `/oauth/init` is limited to 10 requests a minute per IP.
- Edge session: `min(3600, expires_in - 30)` seconds for OAuth modes, 3600 s for service modes.
- Key-pair JWT: 3600 s, minted per request.

### Network modes

- Tableau Server: run the Node edge inside the customer network, pointed at the PrivateLink ingress, so the iframe never reaches public SPCS.
- Tableau Cloud with PrivateLink: the Worker with `SPCS_UPSTREAM=vpc` and the `SPCS_VPC` binding.

### Known limitations

- The broker store is in memory. A container restart signs everyone out, and the service cannot scale beyond one instance without losing sessions.
- Service modes give no per-user Snowflake identity or audit, are reachable by anyone who can reach the edge (the origin check is forgeable), and every user's threads are readable by any caller.
- `TABLEAU_EDGE_SESSION=optional` lets a browser present the sid directly. Set `required` once all clients use the edge.

---

## Power BI

A custom visual (`.pbiviz`) runs in a sandboxed iframe whose `Origin` is `null`, so there is no origin allow-list. CORS is `*` without credentials; a caller proves itself only by holding an edge session or the shared secret. The edge serves no static assets.

### Modes

Two settings work together. The visual mode is baked into the bundle at package time (an unknown value means `entra-sso`). The server mode is `POWERBI_AUTH_MODE`.

| Visual mode     | Server mode            | Prod            | Cortex runs as                | Requires                                                   |
| --------------- | ---------------------- | --------------- | ----------------------------- | ---------------------------------------------------------- |
| `gateway`       | `entra-sso`            | Yes (org store) | Signed-in Entra user          | `POWERBI_GATEWAY=1` on the edge                            |
| `entra-sso`     | `entra-sso`            | Yes (AppSource) | Signed-in Entra user (OBO)    | AppSource or debug visual, `ENTRA_ALLOWED_CLIENT_IDS`      |
| `shared-secret` | `pat`                  | Pilot           | `AGENTS_POWERBI_SVC` (shared) | `ALLOW_POWERBI_SHARED_SECRET_BUILD=1`, secret of 32+ chars |
| `shared-secret` | `local-pat`            | Dev             | PAT owner                     | `NODE_ENV` not `production`                                |

Packaging maps server `pat` or `local-pat` to visual `shared-secret`; `POWERBI_VISUAL_AUTH_MODE=gateway` overrides that. The production service spec uses server `entra-sso`, which requires a forwarded OAuth token and returns 401 without one.

**Recommended default.** `entra-sso`: it is silent, has no device-code step and exposes no sign-in endpoint. `gateway` is an opt-in for visuals published to the organizational store, where Power BI issues no `entra-sso` token: per-user identity and no secret in the bundle. `shared-secret` for trusted-tenant pilots only.

**Gateway and device-code phishing.** With `POWERBI_GATEWAY=1`, `/session/start` hands out an Entra device code to anyone who can reach the edge, not only to the visual. An attacker can start a flow, send the user code to a victim ("enter this code to keep using the report") and, if the victim signs in, receive a session as that victim. Mitigate it with Entra Conditional Access: block the device code flow (authentication flows policy) for everyone except the users of the visual, and require a compliant device or a trusted location for the Snowflake resource app. Train users to enter a code only from a visual they opened themselves.

### Default production flow for org-store visuals (`gateway`)

```mermaid
sequenceDiagram
  participant Vis as Power BI visual
  participant User
  participant Edge
  participant Entra as Entra ID
  participant SPCS
  participant SF as Snowflake Cortex
  Vis->>Edge: POST /session/start
  Edge->>Entra: device code request
  Edge-->>Vis: user code and verification URL
  Vis->>User: show code, open URL
  User->>Entra: sign in and enter code
  Vis->>Edge: POST /session/poll
  Edge->>Entra: poll for token
  Entra-->>Edge: access token for Snowflake scope
  Edge-->>Vis: gateway X-Edge-Session
  Vis->>Edge: /api/* with X-Edge-Session
  Edge->>SPCS: SPCS_PAT plus X-User-Access-Token
  SPCS->>SF: OAUTH token for the user
```

1. `/session/start` and `/session/poll` exist only when `POWERBI_GATEWAY=1`. The device-code client is `GATEWAY_CLIENT_ID`, defaulting to `OBO_CLIENT_ID`; the scope is `<SNOWFLAKE_SCOPE> openid profile`.
2. The Entra access token is used as-is, with no OBO. Snowflake validates it through the External OAuth integration.
3. The gateway session uses its own issuer and salt, so it cannot be replayed as an `entra-sso` session or the reverse.
4. The `id_token` tenant and object IDs are kept as display metadata only; they are not an authorization input.

### Other modes

- **`entra-sso`.** The visual calls `acquireAADTokenService` (needs the `AADAuthentication` privilege) for scope `<guid>_CV_ForPBI`. The edge's `POST /token/exchange` validates the token (see [Entra token validation](#entra-token-validation-teams-and-power-bi)), runs OBO to `SNOWFLAKE_SCOPE`, and returns an edge session. Power BI issues these tokens only to AppSource-published or debug visuals; not to org-store, embedded or Teams-hosted visuals.
- **`shared-secret`.** The visual sends the raw secret as `X-Agents-Session` on every call. The edge checks it and proxies with the ingress PAT only; the container runs Cortex with `SNOWFLAKE_PAT` as `AGENTS_POWERBI_SVC`. Anyone with the `.pbiviz` can extract the secret, so keep the PAT's role read-only and rotate the secret by repackaging.
- **Write-back.** Client-side only (`applyJsonFilter`, `launchUrl`); no Snowflake credential. It is off unless allowed, limited to the admin ceiling intersected with the author's settings, and asks the user to confirm unless auto-apply is on.

### Dev modes

Server `local-pat` runs Cortex as the PAT owner. The server refuses it when `NODE_ENV=production`, but unlike Teams and Tableau it does not check for a loopback bind.

### Token and session lifetimes

- Entra access token: Entra `expires_in`.
- Edge session: `min(3600, expires_in - 30)` seconds.
- `entra-sso` re-acquires silently at 80% of the session lifetime.
- `gateway` prompts the user to sign in again at 95% of the session lifetime.
- `shared-secret`: no expiry until the secret or PAT is rotated.

### Network modes

The Power BI edge supports the same `NETWORK_MODE` values as Teams. Private connectivity is untested for Power BI; see [powerbi-private-connectivity.md](powerbi/powerbi-private-connectivity.md).

### Known limitations

- Embedded, mobile and the live Fabric smoke test are not tested or supported.
- The repo ships no External OAuth integration SQL for Power BI. Create it by hand, mapping `upn` to `LOGIN_NAME`.
- Device-code sign-in can be phished. Restrict it with Entra Conditional Access.
- Some tenants block `launchUrl`, so the user must open the verification URL by hand.
- `shared-secret` and `pat` give no per-user Snowflake identity or audit.

---

## Sigma

The Sigma plugin runs in a third-party iframe and gets no identity token from Sigma, so it signs in separately or runs as a service user. `CurrentUserEmail()` is a hint only and is never bound to a Snowflake identity. Integrations: `AGENTS_SIGMA_OAUTH` (Snowflake OAuth, `OAUTH_CLIENT = CUSTOM`) and, for `external-oauth`, an Entra External OAuth integration (`AGENTS_SIGMA_EXTOAUTH`; see [sigma-install.md](sigma/sigma-install.md#4-auth-modes-and-the-edge-session)). The OAuth broker, PKCE and external exchange are the shared `cortex-server` code that Tableau also uses; the Sigma server passes no host-user binding.

### Modes

`SIGMA_AUTH_MODE` is read by the server and baked into the SPA as `VITE_SIGMA_AUTH_MODE`. The default is `snowflake-oauth`.

| Mode               | Prod  | Cortex runs as            | Requires                                                                     |
| ------------------ | ----- | ------------------------- | ---------------------------------------------------------------------------- |
| `snowflake-oauth`  | Yes   | Signed-in Snowflake user  | `AGENTS_SIGMA_OAUTH`, OAuth client ID and secret (or private key); `OAUTH_ROLE`, or `OAUTH_ANY_ROLE_MODE=ENABLE` for `session:role-any` |
| `external-oauth`   | Yes   | Signed-in Entra user      | Two Entra apps, External OAuth integration with a network policy, Entra egress |
| `keypair-service`  | Pilot | `SNOWFLAKE_USER` (shared) | `SIGMA_ALLOW_KEYPAIR=1`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY`, shared secret |
| `pat`              | Pilot | PAT owner (shared)        | `SNOWFLAKE_PAT`, shared secret, insecure-mode guard                          |
| `local-pat`        | Dev   | PAT owner                 | `ALLOW_INSECURE_AUTH_MODE=1`, insecure-mode guard                            |

### Default production flow (`snowflake-oauth`)

```mermaid
sequenceDiagram
  participant Plug as Sigma plugin (iframe)
  participant Pop as Sign-in popup
  participant Edge
  participant Broker as SPCS broker
  participant SF as Snowflake
  Plug->>Broker: POST /oauth/init
  Broker-->>Plug: one-use ticket
  Plug->>Pop: window.open /oauth/start (user gesture)
  Pop->>Broker: start, PKCE S256
  Broker->>SF: authorize
  SF-->>Broker: callback with code
  Broker->>SF: code for tokens
  Broker-->>Pop: completion page (one-time code)
  Pop->>Plug: postMessage(code), pinned to the edge origin
  Plug->>Edge: POST /session/oauth (sid, code)
  Edge->>Broker: poll (409 pending, 410 unknown)
  Edge-->>Plug: X-Edge-Session
  Plug->>Edge: /api/* with X-Edge-Session
  Edge->>Broker: SPCS_PAT plus sid as X-User-Access-Token
  Broker->>SF: user token mapped from sid
```

1. The plugin posts `POST /oauth/init` and opens `/oauth/start` with a user-gesture `window.open`. There is no `window.opener` dependency, and users must allow popups for the edge origin.
2. The callback page (script `GET /oauth/complete.js`) posts a one-time completion code to the plugin with `postMessage`, pinned to the edge origin. The broker holds the sign-in until `/oauth/poll` receives both the sid and that code; the code lasts 120 s, is single use, and any attempt uses it up. `POST /session/oauth {sid, code}` on the edge then mints an edge session carrying the sid.
3. On `/api/*` the edge opens the session, attaches `Authorization: Snowflake Token="<SPCS_PAT>"` and forwards the sid as `X-User-Access-Token`. The user's access token never reaches the browser.

### Other modes

- **`external-oauth`.** Same popup, sid and broker flow with an Entra PKCE sign-in. The broker validates `aud` against `EXTERNAL_OAUTH_AUDIENCE`; an Entra v1/v2 `aud` mismatch is a popup 401. The user comes from `upn`, which must match a Snowflake `login_name`. The Entra sign-in is the proof of identity; Sigma contributes none.
- **Service modes (`keypair-service`, `pat`).** The plugin calls `POST /session/service`, which mints an edge session pinned to the caller's `Origin` header for 3600 s. It refuses `Origin: null` with 403 `Forbidden origin` and answers 409 in OAuth modes. The origin check is not an access control: any non-browser client can send an allowed `Origin`, so anyone who can reach the edge can mint this session and run as the service user, and read every user's threads. Gate the edge itself; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). The edge then sends `SIGMA_SHARED_SECRET` (at least 32 characters) as `X-Agents-Session` and drops any client-supplied value.
- **`SIGMA_EDGE_SESSION`.** `required` (default) or `optional`. `optional` lets a sessionless `/api` call through and is a dev opt-in only.
- **Origins.** The edge allows its own origin and `ALLOWED_ORIGIN`, plus the OAuth GET navigations (`/oauth/start`, the callback, `GET /oauth/complete.js`); localhost only with `SIGMA_ALLOW_LOCALHOST_ORIGIN=1`. The edge sends `frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com` (override with `SIGMA_FRAME_ANCESTORS`).
- **Write-back.** Uses no Snowflake credential; the plugin sets or clears Sigma controls through the plugin API in the user's Sigma session. It is default-deny: the effective set is the admin ceiling (`SIGMA_ADMIN_CEILING`, or `SIGMA_ALLOW_WRITEBACK` and `SIGMA_WRITEBACK_KINDS`) intersected with the author settings. See [sigma-install.md section 6](sigma/sigma-install.md#6-admin-ceiling).

### Dev modes

`local-pat` runs Cortex as the PAT owner and is subject to the insecure-mode guard. `local-pat` and `pat` are refused when `NODE_ENV=production` or the bind host is not loopback, unless `ALLOW_INSECURE_AUTH_MODE=1`.

### Token and session lifetimes

- Edge session: the Snowflake token's lifetime, at most 3600 s, for OAuth modes; 3600 s for service modes.
- Pending sign-in: 10 minutes. Completion code: 120 s, single use. A full pending table refuses new sign-ins rather than evicting pending ones, and `/oauth/init` is limited to 10 requests a minute per IP.
- Key-pair JWT: minted per request.

### Network modes

`public` is the supported default. `hybrid` and `privatelink` use the Worker with `SPCS_UPSTREAM=vpc` and the `SPCS_VPC` binding and are untested for Sigma; see [sigma-private-connectivity.md](sigma/sigma-private-connectivity.md). The browser and Sigma stay public in every mode.

### Known limitations

- Sigma provides no signed user identity, so a service-mode session proves nothing about the caller (the origin check is forgeable outside a browser) and gives no per-user Snowflake identity or audit.
- The OAuth broker store is in memory: a container restart signs everyone out.
- Sign-in needs popups. If popups and the `target=_blank` fallback both fail in a tenant, stop and ask before changing the default mode.

---

## Salesforce

The LWC `snowflakeAgentChat` hosts a Visualforce iframe that loads the SPA from the static resource `snowflake_agents_ui`; the SPA calls the edge directly. The LWC and the iframe talk over an origin-pinned `postMessage` bridge, so the SPA can ask the LWC for a JWT but never holds a Salesforce session. The edge serves no pages. Integration: `AGENTS_SFDC_EXTOAUTH` (External OAuth, `sub` to `LOGIN_NAME`); see [salesforce-install.md](salesforce/salesforce-install.md#7-auth-modes).

### Modes

`SALESFORCE_AUTH_MODE` is set in `.env`, the container spec, the edge and the custom metadata (`Snowflake_Agents_Config__mdt`); they must agree.

| Mode                        | Prod  | Cortex runs as                         | Requires                                                                 |
| --------------------------- | ----- | -------------------------------------- | ------------------------------------------------------------------------ |
| `external-oauth` (default)  | Yes   | The user whose `LOGIN_NAME` is the Federation ID | Cert `SnowflakeAgentsCert`, `SALESFORCE_JWT_PUBLIC_KEY`, `AGENTS_SFDC_EXTOAUTH` |
| `keypair-service`           | Pilot | `SNOWFLAKE_USER` (shared)              | `SALESFORCE_ALLOW_KEYPAIR=1` in the container spec, `SALESFORCE_SHARED_SECRET` |
| `pat`                       | Pilot | PAT owner (shared)                     | `SNOWFLAKE_PAT`, `SALESFORCE_SHARED_SECRET`                              |
| `local-pat`                 | Dev   | PAT owner                              | Insecure-mode guard                                                      |

Every mode requires the Visualforce origin in `ALLOWED_ORIGIN` (a bare https origin).

### Default production flow (`external-oauth`)

```mermaid
sequenceDiagram
  participant LWC as LWC snowflakeAgentChat
  participant Apex as Apex SnowflakeAgentsJwt
  participant VF as Visualforce SPA
  participant Edge
  participant SPCS
  participant SF as Snowflake Cortex
  VF->>LWC: getJwt (postMessage)
  LWC->>Apex: sign JWT for the running user
  Apex-->>LWC: RS256 JWT (SnowflakeAgentsCert)
  LWC-->>VF: jwt, expiresIn
  VF->>Edge: POST /session/jwt {jwt}
  Edge->>Edge: verify signature, iss, aud, exp, origin
  Edge-->>VF: X-Edge-Session
  VF->>Edge: /api/* with X-Edge-Session
  Edge->>SPCS: SPCS_PAT plus X-User-Access-Token (the JWT)
  SPCS->>SF: OAUTH token for the user
```

1. Apex signs the JWT with `Crypto.signWithCertificate` and the org certificate `SnowflakeAgentsCert`. Claims: `sub` = the user's `FederationIdentifier`, `aud` = the Snowflake account URL, `scp` = `session:role:<role>`, `iss` = the My Domain URL. The private key never leaves Salesforce, and the custom metadata holds no secret.
2. `POST /session/jwt` requires an `Origin` in `ALLOWED_ORIGIN`, verifies the JWT against `SALESFORCE_JWT_PUBLIC_KEY`, its issuer and audience, and refuses one with less than 60 s left. It seals the JWT in an edge session bound to the origin.
3. On `/api/*` the edge opens the session, rechecks the origin, and forwards the JWT unchanged. Snowflake External OAuth verifies it again and maps `sub` to `LOGIN_NAME`, under `AGENTS_SFDC_USER` only (`ANY_ROLE_MODE = DISABLE`).
4. The browser does hold a Snowflake credential here. The Apex-signed JWT travels from Apex through the LWC and the Visualforce SPA in browser JavaScript, and Snowflake External OAuth accepts that same JWT directly. Script running on the page (an XSS, a malicious browser extension) could take it and replay it against Snowflake as the user until it expires. Keep `Jwt_Ttl_Seconds__c` short: the default is 900 s (range 60 to 3600); about 300 s is a good value, since the SPA renews at 80% of the lifetime anyway.

### Other modes

- **Service modes (`keypair-service`, `pat`).** The SPA calls `POST /session/service`, which mints an edge session pinned to the caller's `Origin` header for 3600 s. The origin check is not an access control: any non-browser client can send an allowed `Origin`, so anyone who can reach the edge can mint this session and run as the service user, and read every user's threads. Gate the edge itself; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). The edge then sends `SALESFORCE_SHARED_SECRET` (at least 32 characters) as `X-Agents-Session`; the container requires it before using the service credential. Every Salesforce user shares one Snowflake identity, so Snowflake grants, not Salesforce sharing, decide what the agent can read.
- **Write-back.** Uses no Snowflake credential; DML runs as the user through the LWC (`updateRecord`, `createRecord`), so sharing, field-level security and validation rules apply. Only navigation (`navigateToRecord`, `navigateToList`) auto-runs; `updateField`, `createTask` and `openUrl` wait for the user's Confirm click. It is default-deny: the effective set is `SALESFORCE_WRITEBACK_KINDS` (or `SALESFORCE_ADMIN_CEILING`) intersected with the component settings. *Context fields* is also the update allow-list. See [salesforce-install.md section 9](salesforce/salesforce-install.md#9-write-back-and-admin-ceiling).

### Dev modes

`local-pat` runs Cortex as the PAT owner through the same `/session/service` mint, which is not authenticated at the edge: anyone who can reach the edge gets the service identity. The server refuses it when `NODE_ENV=production` or on a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`.

### Token and session lifetimes

- Apex JWT: `Jwt_Ttl_Seconds__c` on the custom metadata, 900 s default (60 to 3600; about 300 s recommended, because Snowflake accepts the JWT directly for its whole lifetime).
- Edge session: `min(3600, expires_in - 30)` seconds from the JWT's remaining life; 3600 s in service modes.
- The SPA asks the LWC for a new JWT at about 80% of the session lifetime and after a 401. The user sees no prompt.

### Network modes

The Salesforce edge supports the same `NETWORK_MODE` values as Teams. Private connectivity is untested for Salesforce; see [salesforce-private-connectivity.md](salesforce/salesforce-private-connectivity.md). Each mapped user's network policy must allow the SPCS NAT range, or Cortex calls fail with 390422.

### Known limitations

- Each Salesforce user needs a Federation ID that equals an existing Snowflake `LOGIN_NAME`.
- In `external-oauth` the Apex-signed JWT is visible to page script and is replayable against Snowflake until it expires.
- Service modes are reachable by anyone who can reach the edge (the origin check is forgeable), and every user's threads are readable by any caller.
- Anyone who can sign as `SnowflakeAgentsCert` can assert any user. Restrict who can manage certificates and the Apex classes.
- Service modes give no per-user Snowflake identity or audit.

---

## Slack

The Slack app has a bot (DMs, @mentions, the assistant pane, App Home, `/snowflake`) and a web SPA served by the edge. Slack's webhooks carry no user token, so each Slack user links their Snowflake (or Entra) login once, and the edge keeps a sealed refresh token. The full contract is in [slack-architecture.md](slack/slack-architecture.md).

### Modes

`SLACK_AUTH_MODE` is set on the service, the edge and, for the Node edge, `VITE_SLACK_AUTH_MODE` at build time. The default is `snowflake-oauth`.

| Mode                        | Prod  | Cortex runs as            | Requires                                                                 |
| --------------------------- | ----- | ------------------------- | ------------------------------------------------------------------------ |
| `snowflake-oauth` (default) | Yes   | Linked Snowflake user     | Snowflake OAuth integration (`OAUTH_CLIENT = CUSTOM`, PKCE, refresh token), `SNOWFLAKE_OAUTH_CLIENT_ID`/`_SECRET` |
| `external-oauth`            | Yes   | Linked Entra user         | Entra app, External OAuth integration (`upn` to `LOGIN_NAME`), `EXTERNAL_OAUTH_*` |
| `keypair-service`           | Pilot | `SNOWFLAKE_USER` (shared) | `SLACK_ALLOW_KEYPAIR=1`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE`  |
| `pat`                       | Pilot | PAT owner (shared)        | `SNOWFLAKE_PAT`                                                          |
| `local-pat`                 | Dev   | PAT owner                 | Insecure-mode guard                                                      |

Every mode needs `SLACK_SIGNING_SECRET` (edge and server), `SLACK_TEAM_ID` and `SLACK_SHARED_SECRET` (32+ characters, sent by the edge as `X-Agents-Session`).

### Default production flow (`snowflake-oauth`, bot)

```mermaid
sequenceDiagram
  participant Slack
  participant Edge
  participant User as User browser
  participant SF as Snowflake OAuth
  participant SPCS
  participant Cortex as Snowflake Cortex
  Slack->>Edge: event (X-Slack-Signature)
  Edge->>Edge: verify signature, team, rate limit
  Edge->>SPCS: SPCS_PAT, X-Agents-Session, X-Link-Code (no link yet)
  SPCS->>Slack: ephemeral Sign in button
  User->>Edge: /link/start?code=
  Edge->>Slack: Sign in with Slack (OIDC)
  Slack-->>Edge: id_token (team and user must match the code)
  Edge->>SF: authorize, PKCE
  SF-->>Edge: access and refresh tokens
  Edge->>Edge: seal link:<team>:<user> (90 days)
  Slack->>Edge: next event
  Edge->>SPCS: SPCS_PAT, X-Agents-Session, X-User-Access-Token
  SPCS->>SPCS: verify signature again, ack within 3 s
  SPCS->>Cortex: OAUTH token for the user
```

1. The edge verifies `X-Slack-Signature` (HMAC-SHA256 over `v0:<ts>:<raw body>`, 300 s skew), answers `url_verification` itself, and drops (empty 200) a request whose team is not `SLACK_TEAM_ID` or a team over 600 webhooks a minute.
2. The edge forwards the raw body with `SPCS_PAT` and always sets `X-Agents-Session`, which the server compares in constant time before it trusts any identity header. In per-user modes it adds exactly one of `X-User-Access-Token` (at least 120 s left), `X-Link-Code` (single use, 10 minutes) or `X-Link-Transient: 1` (a temporary refresh failure).
3. The server verifies the Slack signature again with `SLACK_SIGNING_SECRET`, acks within 3 s, then runs the turn and calls the Slack Web API with the bot token through an external access integration.
4. **Linking.** The sign-in link goes only to that user. `/link/slack/callback` verifies the Slack `id_token` (JWKS, `iss=https://slack.com`, `aud=SLACK_CLIENT_ID`, nonce) and requires its team and user to equal the code's, so a leaked code cannot attach someone else's Snowflake login. `/link/callback` requires a refresh token and uses up the code's `jti`.
5. **Storage.** The link is sealed with a key derived by HKDF from `BOT_LINK_SECRET` (issuer and salt `agents-embed-slack-link`) and kept 90 days in Workers KV or, on the Node edge, SQLite. A server response with `X-Unlink: 1` deletes it; `/snowflake signout` unlinks a user.

### Other modes

- **The web SPA.** `/link/start?app=1` runs Sign in with Slack (pinned to `SLACK_TEAM_ID`), then the Snowflake or Entra step if the user is not linked, and ends at `/#code=<code>`. The code (issuer `agents-embed-slack-spa-code`) lives 60 s, is single use, and is traded at `POST /session/redeem` for an edge session (issuer and salt `agents-embed-slack-edge`, claims team, user and first sign-in time). On `/api/*` the edge opens the session, looks up the link and attaches the user token; with no link it returns 401 `link_required`. `/api/*` is limited to 120 requests a minute per team:user.
- **Service modes (`keypair-service`, `pat`).** The bot and the SPA run as one shared Snowflake identity, and the SPA sets `perUserHistory: false`. The edge still checks the Slack signature and still sends `X-Agents-Session`, and Slack OIDC still gates the SPA to members of `SLACK_TEAM_ID`.
- **Write-back.** Uses the bot token, not a Snowflake credential. It is default-deny: `SLACK_ALLOW_WRITEBACK` and `SLACK_WRITEBACK_KINDS` (postMessage, scheduleMessage, createCanvas, openUrl) intersected with the channel's `/snowflake writeback` setting (the Home toggle in DMs). Channels other than the current one must be on `SLACK_WRITEBACK_CHANNELS`, and only workspace admins or `SLACK_CHANNEL_ADMINS` change a channel's setting. See [slack-install.md section 7](slack/slack-install.md#7-write-back-and-admin-ceiling).

### Dev modes

`local-pat` runs Cortex as the PAT owner and is subject to the insecure-mode guard. `SLACK_TRANSPORT=socket` makes the server open a Socket Mode connection with `SLACK_APP_TOKEN` and skip the edge; it is for service modes in local dev, and the server refuses it when `NODE_ENV=production`.

### Token and session lifetimes

- Link code: 10 minutes, single use.
- Account link: 90 days. The cached access token is reused until 120 s before it expires, then refreshed. A temporary refresh failure returns 503 with `Retry-After: 5`; a permanent one deletes the link.
- SPA code: 60 s, single use.
- Edge session: at most 3600 s. `POST /session/refresh` renews it until the first sign-in is 12 hours old, then the user signs in with Slack again.

### Network modes

`NETWORK_MODE` changes only the edge-to-SPCS hop. Slack's webhooks reach the edge over the public internet in every mode, and the edge checks the signature in every mode. `hybrid` works like `privatelink` (`--env privatelink`, `SPCS_VPC_SERVICE_ID`); both are untested for Slack. See [slack-private-connectivity.md](slack/slack-private-connectivity.md).

### Known limitations

- Using up a link code's `jti` is atomic on the Node edge (SQLite) but not on Workers KV, where two racing callbacks could both pass. The code is still bound to one team:user and lives 10 minutes.
- Without `SLACK_STATE_TABLE`, event dedupe and token revocation are per process; production requires the table unless `SLACK_SINGLE_REPLICA=1`.
- A pod that crashes after the ack loses that turn; Slack does not retry a 200.
- Service modes give no per-user Snowflake identity or audit.

---

## ServiceNow

The scoped app (Fluent, `apps/servicenow/sn-app`) ships a bridge UI page, `x_<scope>_chat.do`, which runs on the instance origin inside a UI Builder iFrame (workspaces) or the *Snowflake Agents Chat* widget (portals). The bridge frames `<edge>/embed/?inst=<instance origin>`, a chat-core SPA on the edge origin, so `/session/*`, `/api/*` and `/oauth/*` are same-origin calls from the iframe. The bridge and the iframe talk over an origin-pinned `postMessage` bridge (`init`, `getJwt`, `action`); the bridge calls the scoped Scripted REST API `/api/<scope>/agents/*` with the user's ServiceNow session and never sees the edge session. Integration: `AGENTS_SN_EXTOAUTH` (External OAuth, `sub` to `LOGIN_NAME`); see [servicenow-install.md](servicenow/servicenow-install.md#7-auth-modes).

### Modes

`SERVICENOW_AUTH_MODE` is set in `.env`, the container spec and the edge; the scoped app property `x_<scope>.auth_mode` is informational. They must agree.

| Mode                        | Prod  | Cortex runs as                         | Requires                                                                 |
| --------------------------- | ----- | -------------------------------------- | ------------------------------------------------------------------------ |
| `external-oauth` (default)  | Yes   | The user whose `LOGIN_NAME` is the JWT `sub` | JWT provider (`setup-cert.sh`), `SERVICENOW_JWT_{PUBLIC_KEY,ISSUER,AUDIENCE}`, `AGENTS_SN_EXTOAUTH` |
| `snowflake-oauth`           | Yes   | Signed-in Snowflake user               | Snowflake OAuth integration (`OAUTH_CLIENT = CUSTOM`), `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI` |
| `keypair-service`           | Pilot | `SNOWFLAKE_USER` (shared)              | `SERVICENOW_ALLOW_KEYPAIR=1` in the container spec, `SERVICENOW_SHARED_SECRET` |
| `pat`                       | Pilot | PAT owner (shared)                     | `SNOWFLAKE_PAT`, `SERVICENOW_SHARED_SECRET`                              |
| `local-pat`                 | Dev   | PAT owner                              | Insecure-mode guard                                                      |

Every mode requires the instance origin in `ALLOWED_ORIGIN` (a bare https origin). Every Scripted REST route requires the role `x_<scope>.user`.

### Default production flow (`external-oauth`)

```mermaid
sequenceDiagram
  participant Bridge as Bridge page x_scope_chat.do
  participant REST as Scripted REST /agents/jwt
  participant Embed as /embed/ iframe
  participant Edge
  participant SPCS
  participant SF as Snowflake Cortex
  Bridge->>Embed: load /embed/?inst=<instance origin>
  Embed->>Bridge: getJwt (postMessage, to the instance origin only)
  Bridge->>REST: POST jwt (ServiceNow session, X-UserToken)
  REST-->>Bridge: RS256 JWT (GlideJWTAPI, JWT provider key)
  Bridge-->>Embed: jwt, expiresIn
  Embed->>Edge: POST /session/jwt {token, parentOrigin}
  Edge->>Edge: verify signature, iss, aud, sub, iat, exp, lifetime, jti, origin
  Edge-->>Embed: X-Edge-Session
  Embed->>Edge: /api/* with X-Edge-Session
  Edge->>SPCS: SPCS_PAT plus X-User-Access-Token (the JWT)
  SPCS->>SF: OAUTH token for the user
```

1. `SnowflakeAgentsService.jwt()` signs the JWT with `sn_auth.GlideJWTAPI` and the JWT provider named in `x_<scope>.jwt_provider`. Claims: `iss` = `x_<scope>.jwt_issuer` (default the instance URL), `sub` = the user's `user_name` (the default), `employee_number`, or `email` (`x_<scope>.jwt_user_claim`, set from `SERVICENOW_USER_CLAIM`). Use `email` only if users cannot edit their own email (a write ACL on `sys_user.email`, or the field is managed by SSO, LDAP or SCIM); otherwise a user could set a colleague's email and sign in to Snowflake as them. Installs that relied on the old `email` default must set `SERVICENOW_USER_CLAIM=email` explicitly, `aud` = `x_<scope>.snowflake_account_url`, `scp` = `session:role:<x_<scope>.snowflake_role>` (or `session:role-any`), `jti` = a new GUID, lifetime `x_<scope>.jwt_ttl_s`. The private key stays in the instance keystore.
2. Mint routes require `Origin` equal to the edge origin and `Sec-Fetch-Site: same-origin`; the body's `parentOrigin` must be on `ALLOWED_ORIGIN`. `/embed/*` sends CSP `frame-ancestors` with the allowed origins (or `SERVICENOW_FRAME_ANCESTORS`); every other path sends `'none'`.
3. `POST /session/jwt` accepts RS256 only, against `SERVICENOW_JWT_PUBLIC_KEY`, `SERVICENOW_JWT_ISSUER` and `SERVICENOW_JWT_AUDIENCE`, with 30 s clock skew. It requires `sub`, `iat` and `exp`, refuses a lifetime over 900 s or less than 60 s left, and refuses a reused `jti` per edge instance (best effort). It seals the JWT in a session bound to the parent origin.
4. On `/api/*` the edge opens the session, rechecks the parent origin against `ALLOWED_ORIGIN`, and forwards the JWT unchanged. Snowflake External OAuth verifies it again and maps `sub` to `LOGIN_NAME`, under the role in `scp` only (`ANY_ROLE_MODE = DISABLE`).
5. The browser does hold a Snowflake credential here. The GlideJWT-signed token travels from the Scripted REST API through the bridge page and the SPA in browser JavaScript, and Snowflake External OAuth accepts that same JWT directly. Script on either page could take it and replay it against Snowflake as the user until it expires (`jti` replay is checked only at the edge). Keep `x_<scope>.jwt_ttl_s` short; the default is 300 s.

### Other modes

- **`snowflake-oauth`.** The user clicks sign in; the iframe opens a popup through `/oauth/init` and `/oauth/start` (proxied to the server's broker), then trades the broker sid and a one-time completion code at `POST /session/oauth {sid, code}`. The callback page (`GET /oauth/complete.js`) posts the code to the iframe with `postMessage`, pinned to the edge origin; the broker holds the sign-in until `/oauth/poll` gets both. The code lasts 120 s, is single use, and any attempt uses it up; a full pending table refuses new sign-ins rather than evicting them, and `/oauth/init` is limited to 10 requests a minute per IP. The session carries the sid, which only the edge forwards as `X-User-Access-Token`; the server swaps it for the held Snowflake token. `/oauth/*` exists on the edge only in this mode. The bridge iframe must allow popups.
- **Service modes (`keypair-service`, `pat`).** The SPA calls `POST /session/service`, which mints an edge session pinned to the claimed parent origin for 3600 s. The origin check is not an access control: any non-browser client can send an allowed `Origin`, so anyone who can reach the edge can mint this session and run as the service user, and read every user's threads. Gate the edge itself; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). The edge then sends `SERVICENOW_SHARED_SECRET` (at least 32 characters) as `X-Agents-Session`; the container requires it before using the service credential. Every ServiceNow user shares one Snowflake identity, with no per-user history.
- **Write-back.** Uses no Snowflake credential. Navigation (`openRecord`, `openList`, `openUrl`) runs in the bridge page; `openRecord` and `openList` auto-run once, while `openUrl` and every write wait for the user's Confirm click, and the Confirm prompt for `createRecord` lists every field it will set. Writes (`addWorkNote`, `addComment`, `updateField`, `createRecord`) go to `POST /api/<scope>/agents/action`, which runs as the user with `GlideRecordSecure`, so ACLs, business rules and data policies apply, and logs every attempt to `x_<scope>_action_log`. It is default-deny in three layers: `SERVICENOW_WRITEBACK_KINDS` on the server, `x_<scope>.allow_writeback`, `writeback_kinds`, `updatable_fields` and `create_tables` on the instance, and the page's URL settings. See [servicenow-install.md section 9](servicenow/servicenow-install.md#9-write-back-and-admin-ceiling).

### Dev modes

`local-pat` runs Cortex as the PAT owner through the same `/session/service` mint, which is not authenticated at the edge: anyone who can reach the edge gets the service identity. The server refuses it when `NODE_ENV=production` or on a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`. `SERVICENOW_ALLOW_LOCALHOST_ORIGIN=1` admits `http://localhost` parents for the e2e harness; never set it on a deployed edge.

### Token and session lifetimes

- Instance JWT: `x_<scope>.jwt_ttl_s`, 300 s default (60 to 900); the edge refuses more than 900 s.
- Snowflake OAuth (`snowflake-oauth`): held and refreshed by the server's broker, as for Sigma.
- Edge session: `max(1, min(3600, expires_in - 30))` seconds from the token's remaining life; 3600 s in service modes.
- The SPA asks the bridge for a new JWT at about 80% of the session lifetime and after a 401. The user sees no prompt.

### Network modes

The ServiceNow edge supports the same `NETWORK_MODE` values as Teams. Private connectivity is untested for ServiceNow; see [servicenow-private-connectivity.md](servicenow/servicenow-private-connectivity.md). Each mapped user's network policy must allow the SPCS NAT range, or Cortex calls fail with 390422.

### Known limitations

- Each ServiceNow user's `user_name` (or the configured claim) must equal an existing Snowflake `LOGIN_NAME`. The `email` claim is safe only where users cannot edit their email.
- Anyone who can use the JWT provider or edit `SnowflakeAgentsService` can assert any user. Restrict admin and `x_<scope>.admin`, and who can manage keystores and JWT providers.
- Not yet verified live: Snowflake External OAuth accepting a `GlideJWTAPI` token (the provider may add claims of its own).
- Firefox has no `location.ancestorOrigins`, so the SPA trusts the `inst` parameter; CSP `frame-ancestors` and the mint-time origin check still apply.
- In `external-oauth` the instance-signed JWT is visible to page script and is replayable against Snowflake until it expires.
- Service modes give no per-user Snowflake identity or audit, are reachable by anyone who can reach the edge (the origin check is forgeable), and every user's threads are readable by any caller.

---

## Jira

A Forge app (Custom UI, no Forge functions) hosts the SPA in Jira Cloud; the SPA calls the edge directly for the chat stream, and every Forge module that talks to Snowflake reaches the edge through `invokeRemote`, which carries a Forge Invocation Token (FIT). The edge serves no pages. Integration: `JIRA_EDGE_OAUTH` (External OAuth, `TYPE = CUSTOM`, `sub` to `LOGIN_NAME`); see [jira-install.md](jira/jira-install.md#7-auth-modes) and [jira-architecture.md](jira/jira-architecture.md#4-identity).

### Modes

`JIRA_AUTH_MODE` is set on the edge and in the container spec; they must agree.

| Mode                        | Prod  | Cortex runs as                         | Requires                                                                 |
| --------------------------- | ----- | -------------------------------------- | ------------------------------------------------------------------------ |
| `external-oauth` (default)  | Yes   | The user whose `LOGIN_NAME` is their Jira email, or the `JIRA_USER_MAP` entry | `JIRA_OAUTH_*` issuer key on the edge, `JIRA_EDGE_OAUTH` trusting its public key |
| `keypair-service`           | Pilot | `SNOWFLAKE_USER` (shared)              | `JIRA_ALLOW_KEYPAIR=1`, `JIRA_SHARED_SECRET`                             |
| `pat`                       | Pilot | PAT owner (shared)                     | `SNOWFLAKE_PAT`, `JIRA_SHARED_SECRET`                                    |
| `local-pat`                 | Dev   | PAT owner                              | Insecure-mode guard                                                      |

Every mode requires a FIT for an installation in `JIRA_ALLOWED_INSTALLATIONS`, and the Custom UI origin in `ALLOWED_ORIGIN` for `/api/*`. The edge sends `JIRA_SHARED_SECRET` as `X-Agents-Session` on every forward, and the container refuses any request without it (except `local-pat`).

### Default production flow (`external-oauth`)

```mermaid
sequenceDiagram
  participant UI as Forge Custom UI (SPA)
  participant Forge
  participant Edge
  participant Jira as Jira REST
  participant SPCS
  participant SF as Snowflake Cortex
  UI->>Forge: invokeRemote /session/forge
  Forge->>Edge: POST /session/forge (FIT bearer, x-forge-oauth-user)
  Edge->>Edge: verify FIT: JWKS, iss, aud = app ARI, exp, installation, environment, jti
  Edge->>Jira: GET /myself with the user token (once)
  Edge->>Edge: sign 10-minute JWT (sub = email, scp = session:role:AGENTS_JIRA_USER)
  Edge-->>UI: sealed X-Edge-Session (through Forge)
  UI->>Edge: /api/* with X-Edge-Session (CORS from the Forge CDN origin)
  Edge->>SPCS: SPCS_PAT, X-Agents-Session, X-User-Access-Token (the edge JWT)
  SPCS->>SF: OAUTH token for the user
```

1. The FIT is checked against `https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json`: issuer `forge/invocation-token`, audience the full app ARI (`JIRA_FORGE_APP_ARI`), expiry, a 300 s maximum lifetime, `app.installationId` in `JIRA_ALLOWED_INSTALLATIONS` (empty refuses all), `app.environment.type` in `JIRA_FORGE_ENVIRONMENTS` (default `PRODUCTION`), `app.apiBaseUrl` on `api.atlassian.com`, and the `jti` once. A JWKS outage is a 503. `view.getContext()` in the iframe is unsigned and never used for identity.
2. The login name is `JIRA_USER_MAP[accountId]`, otherwise the email `/rest/api/3/myself` returns for the user's own token, which must name the FIT's account. A hidden or invalid email fails closed (403 with the reason).
3. `edge-core/oauth-issuer.ts` signs RS256 with the active key (`JIRA_OAUTH_KEY_ID`), 600 s, with a `jti`. `/.well-known/jwks.json` publishes the active and previous keys. Snowflake maps `sub` to `LOGIN_NAME` under `AGENTS_JIRA_USER` only (`ANY_ROLE_MODE = DISABLE`).
4. The edge session (JWE, HKDF from `EDGE_SESSION_SECRET`) carries the JWT, the account and the installation. The browser cannot read the JWT.

### Comment bot

Comment triggers reach `POST /api/jira/events` with a FIT and the app's token (`x-forge-oauth-system`). The FIT does not sign the event body, so the edge forwards only comments that ask for the bot (app @mention or `JIRA_BOT_TRIGGER`), re-reads the comment's author from Jira with the app token, and in `external-oauth` mints that author's JWT the same way (`JIRA_USER_MAP`, then the email Jira shows the app). The server trusts `X-Jira-*` only with `X-Agents-Session`. Bot write-back also needs `JIRA_BOT_WRITEBACK_KINDS` and the commenter's own Jira permission for each action (`/rest/api/3/permissions/check`), because the app token could do more.

### JSM portal

With `JIRA_PORTAL_AUTH_MODE=keypair-service`, the portal module mints a portal session and the container runs it as `JIRA_PORTAL_SNOWFLAKE_USER` (role `AGENTS_JIRA_PORTAL`, usage on only `JIRA_PORTAL_AGENT_FQN`). Claiming the portal can only downgrade a caller. The portal guard allows only the chat routes, requires the portal agent, and scopes threads to the customer who created them (list filtered; read, run and delete on any other thread is a 404).

### Token and session lifetimes

- FIT: about 25 s (Atlassian); the edge refuses one claiming more than 300 s.
- Edge JWT: 600 s. Edge session: `min(3600, expires_in - 30)`, so 570 s in `external-oauth`; 3600 s otherwise.
- The SPA re-mints through `invokeRemote` at about 80% of the session lifetime and after a 401. The user sees no prompt.

### Network modes

The Jira edge supports the same `NETWORK_MODE` values as Teams, but Forge (Atlassian's servers) and users' browsers must both reach the edge, so it stays public; only the edge to ingress hop can be private. See [jira-private-connectivity.md](jira/jira-private-connectivity.md).

### Known limitations

- Each Jira user needs a visible email that equals a Snowflake `LOGIN_NAME`, or a `JIRA_USER_MAP` entry.
- Anyone holding the edge's issuer key can assert any user in `AGENTS_JIRA_USER`. Keep it only in edge secrets and rotate it with the two-key overlap.
- Service modes give no per-user Snowflake identity or audit.

---

## SAP

The UI5 shell plugin (`ZSFAGENTS_UI`, loaded by a `Shell-plugin` target mapping the admin registers) and the object page section frame `<edge>/embed/?inst=<SAP origin>`, a chat-core SPA on the edge origin, and talk to it over an origin-pinned `postMessage` bridge (`init`, `getJwt`, `action`). The ICF service `/sap/bc/zsfagents` answers only same-origin calls that carry `X-SfAgents: 1`, requires membership of the role `ZSFAGENTS_USER`, and signs a 2-minute RS256 JWT for the logged-on user with the PSE `ZSFAGT` (`SSF_KRN_SIGN`). The edge verifies it against `SAP_JWT_ISSUERS` (issuer `sap:<SID>/<client>`, pinned key and `kid`) and `SAP_JWT_AUDIENCE`, rejects a replayed `jti`, maps the user (`SAP_USER_MAP`, else the email with `SAP_MAP_EMAIL=1`, else 403), signs its own External OAuth token (`SAP_OAUTH_*`; the `SAP_EDGE_OAUTH` integration pins the edge's public key in `EXTERNAL_OAUTH_RSA_PUBLIC_KEY`, and `<edge>/.well-known/jwks.json` publishes it too) and seals it in an edge session bound to the SAP origin. The ABAP token is never forwarded. There is no popup `snowflake-oauth` mode. See [sap-install.md](sap/sap-install.md#6-auth-modes).

### Modes

`SAP_AUTH_MODE` is set in `.env`, the container spec and the edge.

| Mode              | Prod  | Cortex runs as                          | Requires |
| ----------------- | ----- | --------------------------------------- | -------- |
| `external-oauth` (default) | Yes | The user mapped from the ABAP JWT | `SAP_JWT_ISSUERS` (`setup-pse.sh`), `SAP_JWT_AUDIENCE`, `SAP_USER_MAP` or `SAP_MAP_EMAIL`, `SAP_OAUTH_*`, the `SAP_EDGE_OAUTH` integration |
| `keypair-service` | Pilot | `SNOWFLAKE_USER` (shared)               | `SAP_ALLOW_KEYPAIR=1` in the container, `SAP_SHARED_SECRET` |
| `pat`             | Pilot | PAT owner (shared)                      | `SNOWFLAKE_PAT`, `SAP_SHARED_SECRET` |
| `local-pat`       | Dev   | PAT owner                               | Insecure-mode guard, loopback only |

Every mode requires a parent origin in `ALLOWED_ORIGIN` (the Fiori launchpad, Work Zone and SAP GUI bridge origins), enforced by CSP `frame-ancestors` and at every session mint. The SPA is same-origin with the edge, so `/api/*` has no CORS. In the service modes the edge alone sends `SAP_SHARED_SECRET` (32+ characters) as `X-Agents-Session`; client copies of the header are dropped. The service-mode mint (`POST /session/service`) checks only `Origin`, `Sec-Fetch-Site` and `parentOrigin`, which any non-browser client can set, so anyone who reaches the edge can run as the service user; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user). In `external-oauth` the ABAP JWT is the access control, and the origin pin is a CSRF and framing defence.

### Default production flow (`external-oauth`)

```mermaid
sequenceDiagram
  participant FLP as Fiori launchpad (plugin)
  participant ABAP as ICF /sap/bc/zsfagents/jwt
  participant SPA as SPA (edge origin, iframe)
  participant Edge
  participant SPCS
  participant SF as Snowflake Cortex
  SPA->>FLP: postMessage getJwt
  FLP->>ABAP: GET jwt (same origin, X-SfAgents: 1, role ZSFAGENTS_USER)
  ABAP-->>FLP: RS256 JWT signed with PSE ZSFAGT (2 min)
  FLP-->>SPA: JWT (origin-pinned bridge)
  SPA->>Edge: POST /session/jwt
  Edge->>Edge: verify iss, pinned key and kid, aud, exp, jti; map user to LOGIN_NAME
  Edge->>Edge: sign 10-minute JWT (sub = LOGIN_NAME, scp = session:role:AGENTS_SAP_USER)
  Edge-->>SPA: sealed X-Edge-Session (bound to the SAP origin)
  SPA->>Edge: /api/* with X-Edge-Session (same origin)
  Edge->>SPCS: SPCS_PAT, X-User-Access-Token (the edge JWT)
  SPCS->>SF: OAUTH token for the user
```

1. `SAP_JWT_ISSUERS` pins each system (`iss`, for example `sap:S4H/100`) to static SPKI public keys, never a JWKS fetched from the SAP host. A token names its key by `kid` when the issuer has several. RS256 only; `exp`, `iat`, `sub`, `jti`, `sid` and `cli` are required, and `sid`/`cli` must match the system and client in `iss` (`sid=XSUAA` is refused on this route, so an ABAP key cannot pose as a Work Zone handoff); a token minted for more than 300 s, or with under 30 s left, is refused.
2. The `jti` is single use. The replay check is per edge process or isolate, so a replay on another instance is not caught; the 2-minute lifetime bounds it.
3. The login name is `SAP_USER_MAP[<SID>/<client>/<BNAME>]`, otherwise the JWT's email claim when `SAP_MAP_EMAIL=1`. With neither the mint is a 403: the edge never guesses an identity from a user name. Prefer `SAP_USER_MAP`: `SAP_MAP_EMAIL=1` trusts the user-master email, which users can often edit themselves in SU3, so a user could set a colleague's email and sign in to Snowflake as them. Use it only where SU3 email changes are blocked or the email is provisioned centrally.
4. `edge-core/oauth-issuer.ts` signs RS256 with `SAP_OAUTH_KEY_ID`, 600 s, with a `jti`. Snowflake maps `sub` to `LOGIN_NAME` under `SAP_OAUTH_ROLE` only (`ANY_ROLE_MODE = DISABLE`). The ABAP JWT never leaves the edge.

### Other surfaces

- **Object page section** and **SAP GUI** (HTML viewer) use the same bridge and `/session/jwt` call.
- **SAP Build Work Zone**: the managed approuter forwards the user's XSUAA access token to `POST /session/xsuaa`. The edge verifies it against a pinned JWKS, maps the user the same way, and returns a 60 s single-use handoff (issuer `agents-embed-sap-edge-handoff`) that the SPA posts to `/session/jwt`. Everything after the mint is identical on every surface. Work Zone does navigation only.

### Dev modes

`local-pat` runs Cortex as the PAT owner and is refused under `NODE_ENV=production` or a non-loopback bind.

### Token and session lifetimes

- ABAP JWT: 2 minutes by default (at most 5), single use.
- Edge JWT: 600 s. Edge session: `min(3600, expires_in - 30)`, so 570 s in `external-oauth`; at most 3600 s in the service modes.
- The SPA asks the plugin for a new ABAP JWT and re-mints at about 80% of the session lifetime and after a 401. The user sees no prompt while their SAP session is valid.
- Work Zone handoff: 60 s, single use.

### Network modes

The SAP edge supports the same `NETWORK_MODE` values as Teams; `hybrid` and `privatelink` deploy under the Worker's `env.privatelink` (`deploy-edge.sh --hybrid|--privatelink`). The browser-facing edge stays public, because users' browsers load the SPA from it. Private connectivity is untested for SAP; see [Private connectivity](private-connectivity.md).

### Known limitations

- Every SAP user needs a `SAP_USER_MAP` entry, or an email in the user master that equals a Snowflake `LOGIN_NAME` (with `SAP_MAP_EMAIL=1`, which trusts an SU3-editable field; `SAP_USER_MAP` is recommended).
- Write-back: navigation (`openApp`, `setFilter`) auto-runs once; `openUrl` and every write (`addNote`, `updateField`, `createDraft`) wait for the user's Confirm click, and the Confirm prompt for `createDraft` lists every field it will set.
- Anyone holding the edge's issuer key can assert any user in `AGENTS_SAP_USER`, and anyone who can sign with the `ZSFAGT` PSE can assert any SAP user to the edge. Keep both restricted, and rotate the issuer key with the `EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2` overlap.
- Service modes give no per-user Snowflake identity or audit, are reachable by anyone who can reach the edge (the origin check is forgeable), and every user's threads are readable by any caller.

---

## Web SDK

`@snowflake-agents/web-sdk` puts the chat on any web page. The SDK frames `<edge>/embed/`, a chat-core SPA on the edge origin, so `/session/*` and `/api/*` are same-origin calls from the iframe. The embedding page and the iframe talk over an origin-pinned `postMessage` bridge; the page supplies tokens through its `getToken` and never sees the edge session. API: [sdk-api.md](web-sdk/sdk-api.md).

### Modes

| Mode (`WEB_SDK_AUTH_MODE`) | Prod  | Cortex runs as                       | Requires                                                         |
| -------------------------- | ----- | ------------------------------------ | ---------------------------------------------------------------- |
| `embedder-jwt` (default)   | Yes   | The user whose `LOGIN_NAME` is `sub` | `WEB_SDK_JWT_{ISSUER,AUDIENCE}`, a PEM or JWKS URL, a CUSTOM External OAuth integration |
| `oidc`                     | Yes   | The user the IdP names               | `WEB_SDK_OIDC_{ISSUER,AUDIENCE}`, an External OAuth integration for that IdP |
| `keypair-service`          | Pilot | `AGENTS_WEBSDK_SVC` (shared)         | `WEB_SDK_ALLOW_KEYPAIR=1`, `WEB_SDK_SHARED_SECRET`               |
| `pat`                      | Pilot | PAT owner (shared)                   | `WEB_SDK_SHARED_SECRET`                                          |
| `local-pat`                | Dev   | PAT owner                            | Loopback bind, `NODE_ENV` not `production`                       |

Every mode requires the page's origin in `ALLOWED_EMBED_ORIGINS` (https, never `*` or `null`).

**Recommended default.** `embedder-jwt` when the embedding site has its own sign-in and backend; `oidc` when users already hold an access token from an IdP that Snowflake trusts. Service modes suit internal pilots only.

### Default production flow (`embedder-jwt`)

```mermaid
sequenceDiagram
  participant Page as Embedding page
  participant Backend as Embedder backend
  participant Embed as /embed/ iframe
  participant Edge
  participant SPCS
  participant SF as Snowflake Cortex
  Page->>Embed: load /embed/?po=<origin>#n=<nonce>
  Embed->>Page: hello {nonce} (to the parent origin only)
  Page-->>Embed: init
  Embed->>Page: getToken
  Page->>Backend: fetch token for the signed-in user
  Backend-->>Page: { token, expiresIn }
  Page-->>Embed: token
  Embed->>Edge: POST /session/jwt {token, parentOrigin}
  Edge->>Edge: verify signature, iss, aud, TTL, origin, jti, tenant
  Edge-->>Embed: X-Edge-Session
  Embed->>Edge: /api/* with X-Edge-Session
  Edge->>SPCS: SPCS_PAT plus X-User-Access-Token (and X-Agents-Tenant)
  SPCS->>SF: OAUTH token for the user
```

1. Mint routes require `Origin` equal to the edge origin and `Sec-Fetch-Site: same-origin`; the body's `parentOrigin` must be on `ALLOWED_EMBED_ORIGINS` (and the tenant's origins). Every proxied call rechecks the session's pinned origin. These checks stop a browser page on another site from minting or using a session (CSRF, framing); they do not stop curl, which can send any `Origin` and `Sec-Fetch-Site`. In `embedder-jwt` and `oidc` the token is the access control.
2. `/embed/*` sends CSP `frame-ancestors` with the allowed origins; every other path sends `'none'`.
3. The JWT must be RS256 or ES256, carry `iss`, `aud`, `sub`, `iat` and `exp`, live at most `WEB_SDK_JWT_MAX_TTL_S`, and have at least 60 s left. An `origin` claim, when present, must equal the parent origin; `azp` is not checked, so put the origin binding in `origin`. `jti` is optional: when present, a reused `jti` is refused per edge instance (best effort); a token without one can be minted into any number of sessions until it expires.
4. The edge forwards the token unchanged; Snowflake External OAuth verifies it again and maps `sub` to `login_name` and `scp` (`session:role:<ROLE>`) to the role. So the token the page's `getToken` returns is itself a Snowflake credential for its lifetime, held by page JavaScript; keep `WEB_SDK_JWT_MAX_TTL_S` short. The same applies to the IdP token in `oidc`.
5. **Tenants.** With `WEB_SDK_TENANTS` set, the tenant claim (`WEB_SDK_TENANT_CLAIM`, default `tenant`) is required, `scp` must name the tenant's role, and the tenant's origins narrow the global list. The server rechecks the claim and role against the token, refuses a mismatching `X-Agents-Tenant`, and applies the tenant's agent allow-list.

### Other modes

- **`oidc`.** The same flow through `POST /session/oidc`. The edge verifies the token against the issuer's JWKS (discovery cached 10 minutes, or `WEB_SDK_OIDC_JWKS_URL`) and the audience, then passes it through. Token exchange is not implemented, so the IdP's audience and scopes must satisfy the External OAuth integration.
- **`keypair-service` and `pat`.** `POST /session/service` mints a session of 1 h, pinned to the claimed parent origin. The edge adds `WEB_SDK_SHARED_SECRET` as `X-Agents-Session`; the container runs Cortex as the service user. The mint checks only headers and a body field that any non-browser client can set, and the allowed origins are public in the `frame-ancestors` header, so anyone on the internet who can reach the edge gets the shared identity, whatever access control the embedding page has. Thread history is not per user: any caller can list and read every user's threads. Put the edge behind Cloudflare Access, an IP allowlist or a private network; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user).
- **Write-back.** Client-side only: the SDK hands each action to the page's `onAction`, which holds no Snowflake credential. Effective kinds are `WEB_SDK_ACTION_CEILING` ∩ the page's `allowedActions`, default-deny. `navigate`, `setFilter` and custom kinds run once, without a click, only in an answer streamed in the current page session; `openUrl` always waits for the user's Confirm click, and a fence in thread history waits for Confirm too.

### Dev modes

Server `local-pat` runs Cortex as the PAT owner. The server refuses it when `NODE_ENV=production` or on a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`. `WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1` admits `http://localhost` embedders for local examples; never set it on a deployed edge.

### Token and session lifetimes

- Embedder JWT: at most `WEB_SDK_JWT_MAX_TTL_S` (900 s default, 3600 s maximum).
- OIDC token: the IdP's `exp`.
- Edge session: `max(1, min(3600, expires_in - 30))` seconds from the token's remaining life; 3600 s in service modes.
- The embed calls `getToken` again at about 80% of the session lifetime and after a 401.

### Network modes

The Web SDK edge supports the same `NETWORK_MODE` values as Teams. Private connectivity is untested for the Web SDK; see [web-sdk-private-connectivity.md](web-sdk/web-sdk-private-connectivity.md).

### Known limitations

- The embedder's signing key can assert any user and tenant. Keep it on the embedder backend and treat it as an admin credential.
- `jti` replay protection is per edge instance and applies only to tokens that carry a `jti`; give every token one and keep TTLs short.
- The embedder JWT or IdP token passes through page JavaScript and Snowflake accepts it directly until it expires.
- Firefox has no `location.ancestorOrigins`, so the embed falls back to the `po` parameter. CSP `frame-ancestors`, the nonce and the mint-time origin check still apply.
- Service modes give no per-user Snowflake identity or audit, are reachable by anyone who can reach the edge (the origin check is forgeable), and every user's threads are readable by any caller.

---

## Token lifetime summary

| Host and mode                  | User credential                    | Edge session                     | User sees a prompt                       |
| ------------------------------ | ---------------------------------- | -------------------------------- | ---------------------------------------- |
| Teams `production` tab         | Entra `expires_in` (60 to 90 min)  | `min(3600, expires_in - 30)` s   | No, while Teams SSO is silent            |
| Teams bot                      | Refreshed from a 90-day link       | None                             | Sign-in card when unlinked or expired    |
| Tableau `snowflake-oauth`      | Refreshed, 12 h broker cap         | `min(3600, expires_in - 30)` s   | Popup after 12 h or a restart            |
| Tableau `external-oauth`       | Refreshed, 12 h broker cap         | `min(3600, expires_in - 30)` s   | Popup after 12 h or a restart            |
| Tableau service modes          | None per user                      | 3600 s                           | No                                       |
| Power BI `entra-sso`           | Entra `expires_in`                 | `min(3600, expires_in - 30)` s   | No (silent at 80%)                       |
| Power BI `gateway`             | Entra `expires_in`                 | `min(3600, expires_in - 30)` s   | Device code again at 95%                 |
| Power BI `shared-secret`       | None per user                      | None (raw secret)                | No                                       |
| Sigma `snowflake-oauth`        | Refreshed by the broker            | At most 3600 s                   | Popup after expiry or a restart          |
| Sigma `external-oauth`         | Refreshed by the broker            | At most 3600 s                   | Popup after expiry or a restart          |
| Sigma service modes            | None per user                      | 3600 s                           | No                                       |
| Salesforce `external-oauth`    | `Jwt_Ttl_Seconds__c` (900)         | `min(3600, expires_in - 30)` s   | No, the SPA requests a new Apex JWT at 80% |
| Salesforce service modes       | None per user                      | At most 3600 s                   | No                                       |
| Slack bot (per-user modes)     | Refreshed from a 90-day link       | None                             | Sign-in button when unlinked             |
| Slack SPA (per-user modes)     | Refreshed from a 90-day link       | At most 3600 s, renewed until 12 h after sign-in | Sign in with Slack after 12 h |
| Slack service modes            | None per user                      | At most 3600 s, renewed until 12 h after sign-in | Sign in with Slack after 12 h (SPA) |
| ServiceNow `external-oauth`    | `x_<scope>.jwt_ttl_s` (300)        | `min(3600, expires_in - 30)` s   | No, the SPA requests a new instance JWT at 80% |
| ServiceNow `snowflake-oauth`   | Refreshed by the broker            | At most 3600 s                   | Popup after expiry or a restart          |
| ServiceNow service modes       | None per user                      | 3600 s                           | No                                       |
| Jira `external-oauth` (SPA)    | Edge-signed JWT, 600 s             | 570 s                            | No, the SPA re-mints through Forge at 80% |
| Jira bot (`external-oauth`)    | Edge-signed JWT per comment, 600 s | None                             | No                                       |
| Jira service modes and portal  | None per user                      | At most 3600 s                   | No                                       |
| SAP `external-oauth`           | Edge-signed JWT, 600 s             | 570 s                            | No, the SPA re-mints through the plugin  |
| SAP service modes              | None per user                      | At most 3600 s                   | No                                       |
| Web SDK `embedder-jwt`         | `WEB_SDK_JWT_MAX_TTL_S` (900)      | `min(3600, expires_in - 30)` s   | No, the page's `getToken` runs at 80%    |
| Web SDK `oidc`                 | IdP `exp`                          | `min(3600, expires_in - 30)` s   | No, the page's `getToken` runs at 80%    |
| Web SDK `keypair-service` / `pat` | None per user                   | 3600 s                           | No                                       |

## Configuring lifetimes

No setup wizard field controls these.

- Entra access-token lifetime: a [configurable token lifetime](https://learn.microsoft.com/en-us/entra/identity-platform/configurable-token-lifetimes) policy on the Snowflake resource app. External OAuth integrations have no access-token validity parameter.
- Tableau OAuth modes: the broker caps every session at 12 hours, whatever the refresh-token validity on the integration.
- PATs: set the expiry when minting, and rotate before it lapses.

---

## What to tell an auditor

- In production modes the browser never holds the ingress PAT. In Teams, Power BI, Slack, Jira, SAP, and the Tableau, Sigma and ServiceNow OAuth modes it never holds a token Snowflake accepts either: it holds an encrypted edge session, plus an opaque sid in the OAuth broker modes.
- Salesforce `external-oauth`, ServiceNow `external-oauth` and Web SDK `embedder-jwt` are different. The Apex-signed, GlideJWT-signed or embedder-signed JWT passes through browser JavaScript on its way to `/session/jwt`, and the edge forwards it unchanged, so Snowflake External OAuth accepts that same JWT directly. Script running in the page (an XSS, a malicious extension) can take it and call Snowflake as that user until it expires. Keep the TTL short (Salesforce `Jwt_Ttl_Seconds__c`, ServiceNow `x_<scope>.jwt_ttl_s`, `WEB_SDK_JWT_MAX_TTL_S`). Web SDK `oidc` likewise hands the IdP access token through the page.
- Service modes on Tableau, Sigma, Salesforce, ServiceNow, SAP and the Web SDK are gated only by `Origin` checks that any non-browser client can pass. Anyone who can reach the edge can use the service identity, and read every user's thread history. Put the edge behind Cloudflare Access, an IP allowlist or a private network; see [Service modes](#service-modes-anyone-who-reaches-the-edge-is-the-service-user).
- Dev modes (`local-oauth`, `local-pat`) do expose a token or PAT to the browser, and are refused in production by the insecure-mode guards.
- The ingress PAT opens the SPCS front door. It is minted with `ROLE_RESTRICTION`, held only by the edge, and is not the identity Cortex runs as when a user token is present.
- Per-user modes have no silent fallback to a shared credential. Tableau's `TABLEAU_ALLOW_PAT_FALLBACK` is the only opt-in exception.
- Service modes (Tableau, Sigma, Salesforce, Slack, ServiceNow, Jira and Web SDK `keypair-service` and `pat`, the Jira JSM portal, Power BI `shared-secret`) run as one shared Snowflake user. The host-side gate is real only for Slack (request signature, workspace sign-in) and Jira (Forge Invocation Token); elsewhere it is an origin check. They suit tightly controlled pilots, not per-user Snowflake governance. The Power BI shared secret ships inside the visual.
- The Teams bot runs as each linked user, verifies every inbound Bot Connector JWT twice, and stores refresh tokens encrypted for at most 90 days.
- The Slack bot verifies the Slack request signature at the edge and again in the container, runs as each linked user in the per-user modes, and stores links encrypted for at most 90 days. A link is bound to the Slack team and user that Sign in with Slack proved.
- ServiceNow write-back runs as the signed-in ServiceNow user through `GlideRecordSecure`, is capped by the instance's own properties as well as the server ceiling, and every write is logged in `x_<scope>_action_log`.
- User mapping is directory-driven: the Entra UPN (or the Snowflake OAuth login) must match an existing Snowflake user. Agents Embed does not provision users.
- Rotate PATs, `EDGE_SESSION_SECRET`, `BOT_LINK_SECRET` and shared secrets as you would any credential. Rotating `EDGE_SESSION_SECRET` signs everyone out. Rotate Teams Entra client secrets with `apps/teams/scripts/rotate-entra-secret.sh`.

---

## Adding a host to this page

When you add a host (see [adding-a-host.md](adding-a-host.md)):

1. Add a `## <Host>` section with these subsections, in order: Modes, Default production flow (with one Mermaid sequence diagram), Other modes, Dev modes, Token and session lifetimes, Network modes, Known limitations.
2. Add one row per mode to the [cross-host matrix](#cross-host-matrix) and the [token lifetime summary](#token-lifetime-summary).
3. Give the host's edge session its own issuer and HKDF salt, and list them under [Edge session](#edge-session).
4. Name the host's service user under [Ingress PAT](#ingress-pat).
5. Add any service mode to the auditor list, and state what the browser holds in each mode.
