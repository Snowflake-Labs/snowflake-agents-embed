# Tableau install guide

Snowflake Agents for Tableau (Unofficial) is a dashboard extension for Tableau Cloud, Tableau Server and Tableau Desktop.
Complete the [master install guide](../install-guide.md) first. Auth, network modes and packaging follow Teams as closely as a
third-party iframe host allows; see [authentication-patterns.md](../authentication-patterns.md).

Cortex Code operators: [`skills/tableau-deploy`](../../skills/tableau-deploy/SKILL.md) (full Path A / Path B) and
[`skills/tableau-deploy-edge-node`](../../skills/tableau-deploy-edge-node/SKILL.md) (self-hosted Node edge). Scripts under
`apps/tableau/scripts/` are not executable; invoke with `bash`. `snow -c <conn>` goes after the subcommand.

Other Tableau docs:

- [tableau-troubleshooting.md](tableau-troubleshooting.md): symptom-driven fixes for install and runtime errors.
- [tableau-native-app.md](tableau-native-app.md): Native App (Path B) deploy, wizard, failures and teardown.

## Contents

1. [Extra prerequisites](#1-extra-prerequisites)
2. [Install (Path A, standalone SPCS)](#2-install-path-a-standalone-spcs)
3. [Dashboard extension (.trex)](#3-dashboard-extension-trex)
4. [Auth modes](#4-auth-modes), including the [edge session](#edge-session)
5. [Network modes](#5-network-modes), including [network policies](#network-policies)
6. [Admin ceiling](#6-admin-ceiling)
7. [Native App (Path B)](#7-native-app-path-b), detailed in [tableau-native-app.md](tableau-native-app.md)
8. [Verify](#8-verify)
9. [Operations](#9-operations)
10. [Tear down](#10-tear-down)
- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. Auth-mode e2e](#appendix-b-auth-mode-e2e)

## 1. Extra prerequisites

On top of the [master install guide](../install-guide.md) prerequisites:

| Tool / access | Notes |
|---|---|
| Tableau Cloud or Server site admin | Needed to allowlist the extension with **full data**. Desktop needs no admin step. |
| `snow` CLI | Connection with ACCOUNTADMIN for bootstrap and SYSADMIN for the service. `-c <conn>` goes after the subcommand. |
| Docker | Builds and pushes the `linux/amd64` image. Must be running before `deploy-spcs.sh`. |
| Cloudflare account and `wrangler` | Hosts the edge Worker `agents-embed-tableau` (public Worker). Self-hosted Node edge: [`tableau-deploy-edge-node`](../../skills/tableau-deploy-edge-node/SKILL.md). |
| Node 22+ | Builds the extension SPA and generates the `.trex`. |
| A Cortex agent | `AGENTS_TABLEAU_USER` needs `USAGE` on the agent, its database and schema. |

Do not run Teams scripts for a Tableau install: Tableau has its own database (`AGENTS_TABLEAU_APP_DB`), role, service user and
network policy. There is no Streamlit setup wizard for Tableau Path A; configuration is `apps/tableau/.env`.


## 2. Install (Path A, standalone SPCS)

Account objects only — no Native App. Image path is `IMAGE_REPO`, not `NA_IMAGE_REPO`.
`CREATE SERVICE` as **SYSADMIN** (ACCOUNTADMIN must not own the service). Confirm
`SELECT CURRENT_ACCOUNT_NAME()` before any state-changing SQL.

Copy [`apps/tableau/.env.example`](../../apps/tableau/.env.example) to `apps/tableau/.env`.
Required keys (presence only; never print values): `SNOWFLAKE_ACCOUNT` (org-account,
hyphens), `TABLEAU_AUTH_MODE`, `TABLEAU_SHARED_SECRET` (≥ 32 chars), `DEFAULT_AGENT_FQN`,
`TAB_BASE_HOST` or `TAB_BASE_URL` (the edge host; set it before the Worker exists). The scripts
below write the rest with `env_set` (mode 0600): `SPCS_PAT` (and `SNOWFLAKE_PAT` in `pat`),
`OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI`, `OAUTH_ROLE`, `SPCS_BASE` and
`EDGE_SESSION_SECRET`. `OAUTH_CLIENT_PRIVATE_KEY` replaces the client secret if you prefer an
RS256 assertion. `external-oauth` also needs `EXTERNAL_OAUTH_ISSUER`, `EXTERNAL_OAUTH_CLIENT_ID`,
`EXTERNAL_OAUTH_AUDIENCE`, and the same `OAUTH_REDIRECT_URI` (iframe edge `/oauth/callback`).
`local-pat` is loopback-only: `deploy-spcs.sh` never renders it for SPCS.

**1.** Bootstrap (ACCOUNTADMIN):

```bash
snow sql --enable-templating none -f apps/tableau/scripts/bootstrap-dev-spcs.sql
```

Creates `AGENTS_TABLEAU_APP_DB`, `IMAGE_REPO`, compute pool `AGENTS_TABLEAU_APP_POOL`,
EAI (`SF_EGRESS` plus `ENTRA_EGRESS` for Entra token/JWKS hosts), empty secrets, role
`AGENTS_TABLEAU_USER`, service user `AGENTS_TABLEAU_SVC`, and SYSADMIN grants.
`external-oauth` needs `ENTRA_EGRESS` on that EAI; without it the container cannot
reach `login.microsoftonline.com` (`ENOTFOUND` on `/oauth/callback`). Grant `USAGE` on the
default agent (and its database and schema) to `AGENTS_TABLEAU_USER`.

**2.** User-level network policy on the service user (do not edit the account
policy, and do not edit `ACCOUNT_VPN_POLICY_SE`). The policy is
**`AGENTS_TABLEAU_INGRESS_POLICY`** on `AGENTS_TABLEAU_SVC` (never `SNOWFLAKE_USER`; the script
refuses a user outside `AGENTS_TABLEAU_*`). It covers two hops:

- Worker → SPCS ingress: Cloudflare IPv4 ([ips-v4](https://www.cloudflare.com/ips-v4)).
- Container → Cortex in `pat` and `keypair-service` (`SNOWFLAKE_HOST_MODE=account`): the compute-pool public NAT `/24`.

(Teams T8 attaches the NAT range to `CORTEX_TEAMS_OAUTH` instead; do not copy that SQL here.)

```bash
bash apps/tableau/scripts/set-svc-network-policy.sh            # dry run
bash apps/tableau/scripts/set-svc-network-policy.sh --apply
```

The first `--apply` has only the Cloudflare ranges: the NAT is unknown until the service calls
Cortex. After a 390422 on `/api/threads`, find the pool NAT `/24` as described in
[spcs-nat.md](../spcs-nat.md) (the dry run prints each blocked public IP as a candidate but does not
add it; anyone can cause a blocked login for this user), then pass `--nat-cidr <prefix>/24 --apply`.
Extras already on the policy are kept. `--allow-observed` adds every candidate at once. Never
allowlist a private `10.x` or `0.0.0.0/0`. A laptop PAT call to the ingress is then blocked by design.

**3.** Ingress PAT. A PAT needs the user policy from step 2.

```bash
bash apps/tableau/scripts/mint-svc-pat.sh            # plan
bash apps/tableau/scripts/mint-svc-pat.sh --apply
```

Mints `AGENTS_TABLEAU_INGRESS_PAT` on `AGENTS_TABLEAU_SVC` with `ROLE_RESTRICTION = 'AGENTS_TABLEAU_USER'`
and saves it as `SPCS_PAT` (and `SNOWFLAKE_PAT` when `TABLEAU_AUTH_MODE=pat`). It never prints the token
and refuses an existing `SPCS_PAT` unless `--replace` (which removes the old token first).

**4.** `snowflake-oauth` only: the OAuth integration the edge's sign-in broker uses.

```bash
bash apps/tableau/scripts/create-oauth-integration.sh            # plan: prints the SQL
bash apps/tableau/scripts/create-oauth-integration.sh --apply
```

Creates `AGENTS_TABLEAU_OAUTH` (confidential client, PKCE, refresh tokens) with
`OAUTH_REDIRECT_URI = <edge>/oauth/callback` (from `TABLEAU_EDGE_URL`, else `TAB_BASE_URL`/`TAB_BASE_HOST`),
`PRE_AUTHORIZED_ROLES_LIST = ('AGENTS_TABLEAU_USER')` with `OAUTH_ANY_ROLE_MODE = 'DISABLE'`,
`BLOCKED_ROLES_LIST` (ACCOUNTADMIN, ORGADMIN, SECURITYADMIN) and `NETWORK_POLICY = AGENTS_TABLEAU_INGRESS_POLICY`
(`--network-policy <name>` for another). It then saves `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`,
`OAUTH_REDIRECT_URI` and `OAUTH_ROLE` to `.env` without printing them. `--any-role` leaves `OAUTH_ROLE`
empty (`session:role-any`). An existing integration is refused unless `--replace`, which re-creates it with
a new client id and secret (every user signs in again). See [Network policies](#network-policies) for
which policy the integration needs.

**5.** Fill secrets from `.env` (run it again whenever a secret key in `.env` changes):

```bash
bash apps/tableau/scripts/fill-dev-secrets.sh
```

**6.** Create the service (Docker must be up):

```bash
bash apps/tableau/scripts/deploy-spcs.sh --create
```

It validates `.env` (`VALIDATE_FOR=spcs-create`: an empty `SPCS_BASE` is only a warning), renders
[`service_spec.yml`](../../apps/tableau/service_spec.yml) for `TABLEAU_AUTH_MODE` (the mode's secret mounts,
`OAUTH_ROLE`, the admin ceiling, CORS from `TAB_BASE_HOST`), checks every mounted secret exists, builds and
pushes the image, runs `CREATE SERVICE` as SYSADMIN pinned to the pushed digest, grants
`!ALL_ENDPOINTS_USAGE` to `AGENTS_TABLEAU_USER` and `AGENTS_TABLEAU_SVC`, prints the ingress URL and saves it
as `SPCS_BASE`. An older `SPCS_BASE` from a dropped service is replaced. `pat` needs
`ALLOW_INSECURE_AUTH_MODE=1`; `local-pat` is refused. The smoke test is skipped while the Worker does not
exist yet.

Later rolls: `deploy-spcs.sh` (re-pins the digest; the rest of the live spec is unchanged). After a
`.env` change to the auth mode, the OAuth keys or the ceiling: `deploy-spcs.sh --respec` re-renders the
spec and runs `ALTER SERVICE … FROM SPECIFICATION`. That is also how a service created from
`create-dev-service.sql` (which boots in `local-pat`) moves to its real mode; a plain roll warns when the
live mode differs from `.env`.

**7.** Edge Worker (`packages/tableau-edge`, name `agents-embed-tableau`). `set-edge-secrets.sh`
needs `SPCS_BASE` (step 6) and an existing Worker, so create the Worker first:

```bash
bash apps/tableau/scripts/deploy-edge.sh --create --public
bash apps/tableau/scripts/set-edge-secrets.sh
bash apps/tableau/scripts/deploy-edge.sh --no-build --public
```

`set-edge-secrets.sh` puts `SPCS_BASE`, `SPCS_PAT`, `TABLEAU_SHARED_SECRET`,
`TABLEAU_AUTH_MODE`, `EDGE_SESSION_SECRET` (generated into `.env` if empty) and
`TABLEAU_EDGE_SESSION` (never print them). `secret put` alone leaves warm isolates;
always `deploy-edge.sh` after. `deploy-edge.sh` builds the SPA with `VITE_TABLEAU_AUTH_MODE` from
`.env`; the build holds no secret. The extension trades its
sign-in (OAuth modes) or its origin (service modes) for an `X-Edge-Session` at
`/session/*`, and the edge attaches every credential itself. See
[Edge session](#edge-session). Tableau iframe `Origin` is
`https://*.online.tableau.com`. The edge CSP's `frame-ancestors` allows Tableau Cloud
(`https://*.online.tableau.com`); for Tableau Server, set `TABLEAU_FRAME_ANCESTORS` to the
server origin, which replaces the default. Tableau Desktop's web view has no origin
`frame-ancestors` can match, so the edge leaves the directive off for its
`Tableau Desktop … QtWebEngine` User-Agent.

**8.** Package and allowlist the dashboard extension: [§ 3](#3-dashboard-extension-trex).

**9.** Smoke:

```bash
TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> CONN=<snow connection> bash apps/tableau/scripts/smoke-test.sh
```

It waits up to `SMOKE_WAIT_S` seconds (default 120) for the edge, and checks service `READY` only when `CONN` or `SERVICE` is set and `snow` is installed.
Expect `/healthz` 200, `/` 200, unauthenticated `curl` `/api/agents` **401 or 403**
(no Origin / no session — this does not prove Cortex). Then sign in from the loaded extension; a
`GET /api/threads` should be **200**. A 390422 there in `pat` or `keypair-service` is the missing NAT
`/24` (step 2).

Production auth should be `TABLEAU_AUTH_MODE=snowflake-oauth` (see [§ 4](#4-auth-modes)).

**10.** Sample workbook (optional). [`examples/superstore-360/tableau`](../../examples/superstore-360/tableau/README.md)
has six Superstore 360 dashboards, each with an agent zone that opens on
`SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`.

![Superstore 360 Overview with the agent zone](images/tableau-superstore-overview.png)

1. Build the data and agent, after this install so `AGENTS_TABLEAU_USER` exists
   (`10_grants.sql` skips a missing role; re-run `--only 10` if it did):

   ```bash
   cd examples/superstore-360 && ./run-all.sh -c <conn>
   ```

   This includes `06_tableau_dashboards.sql`, which builds `SALES_TARGET` and
   `SALES_COMMISSION`.
2. Grant each viewer `AGENTS_TABLEAU_USER`. The workbook's data connections sign in
   with per-user Snowflake OAuth as that role, on warehouse `XSMALL`. Snowflake OAuth
   blocks `ACCOUNTADMIN`, `SECURITYADMIN` and `ORGADMIN`, so do not use them as the
   connection role. Tableau Cloud uses Snowflake's built-in Tableau partner OAuth and
   needs nothing more. For Tableau Desktop or Server with a custom integration:

   ```sql
   CREATE SECURITY INTEGRATION IF NOT EXISTS TABLEAU_DESKTOP_OAUTH
     TYPE = OAUTH ENABLED = TRUE OAUTH_CLIENT = TABLEAU_DESKTOP;
   -- Tableau Server: OAUTH_CLIENT = TABLEAU_SERVER
   ```
3. Generate a workbook for your account and edge. The committed `.twb` holds a
   placeholder server (`account.snowflakecomputing.com`) and edge
   (`https://your-edge.example.com`); the script replaces both. Use the edge
   allowlisted in [§ 3](#3-dashboard-extension-trex):

   ```bash
   cd examples/superstore-360/tableau
   ./make-workbook.sh --account-url https://<org-account>.snowflakecomputing.com \
     --edge-url https://<TAB_BASE_HOST> --twbx
   ```

   See the [workbook README](../../examples/superstore-360/tableau/README.md#open-the-workbook).
4. Open `superstore-snowflake-agents/superstore-snowflake-agents.local.twb` in Desktop,
   or publish the `.local.twbx` to Cloud with **Prompt user** credentials (embed nothing):

   ```bash
   python3 apps/tableau/scripts/publish-workbook.py --env apps/tableau/.env \
     --twb examples/superstore-360/tableau/superstore-snowflake-agents/superstore-snowflake-agents.local.twbx
   ```

The zones opt in to every write-back action; the admin ceiling ([§ 6](#6-admin-ceiling)) still decides
which run.

![The agent applying Region and Order Date filters on Overview, with write-back allowed (2x speed)](images/tableau-superstore-writeback.gif)

## 3. Dashboard extension (.trex)

The `.trex` manifest points Tableau at the edge origin, so regenerate it whenever `TAB_BASE_HOST` changes.

1. Generate it:

   ```bash
   node packages/tableau/scripts/generate-trex.mjs https://<TAB_BASE_HOST>
   ```

2. Tableau Cloud or Server: a site admin allowlists the edge URL with **full data** (Settings → Extensions, or
   `python3 apps/tableau/scripts/site-extensions.py apply --yes --edge https://<TAB_BASE_HOST>`; `plan` previews it). Desktop needs no admin step.
3. Authors add an Extension object to a dashboard and pick **Access Local Extensions** →
   `packages/tableau/snowflake-agents.trex`.
4. Allow popups for the edge origin; OAuth PKCE uses a popup.

## 4. Auth modes

| Mode                          | When to use                                         | Snowflake identity                                          |
| ----------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| `snowflake-oauth` (default) | Production                                          | The signed-in user (PKCE + RS256 client assertion)          |
| `external-oauth`            | Entra-backed Snowflake External OAuth               | The signed-in Entra user (`upn` -> `login_name`)            |
| `keypair-service`           | Admin opt-in (`TABLEAU_ALLOW_KEYPAIR=1`)          | Service user; `TableauServerUsername` is attribution only |
| `local-pat` / `pat`       | Local / first boot (`ALLOW_INSECURE_AUTH_MODE=1`) | Shared PAT                                                  |

The edge always attaches `Authorization: Snowflake Token="<SPCS_PAT>"` for
ingress. What the browser sends depends on the mode:

- **`snowflake-oauth`:** the SPA holds an opaque sid. It sends the sid only to
  `/session/oauth` and `/oauth/refresh`; on `/api` it sends the edge session, and the edge
  forwards the sid as `X-User-Access-Token`. The edge never attaches
  `TABLEAU_SHARED_SECRET` in the OAuth modes. Allow popups for `/oauth/start`.
  - **Role:** set `OAUTH_ROLE=<ROLE>` to request `session:role:<ROLE>` (preferred; the
    integration may use `OAUTH_ANY_ROLE_MODE = 'DISABLE'`). Unset, the broker requests
    `session:role-any`, which needs `OAUTH_ANY_ROLE_MODE = 'ENABLE'` and activates the
    user's `DEFAULT_ROLE`; sign-in fails with "role ... explicitly blocked" if that role
    is in the integration's `BLOCKED_ROLES_LIST` (e.g. ACCOUNTADMIN).
  - **Build and integration:** the SPA auth mode is a build-time value. Build with
    `VITE_TABLEAU_AUTH_MODE=snowflake-oauth` (default `pat`), then `deploy-edge.sh --no-build`.
    `create-oauth-integration.sh` ([§ 2 step 4](#2-install-path-a-standalone-spcs)) creates the
    `SECURITY INTEGRATION ... TYPE = OAUTH OAUTH_CLIENT = CUSTOM OAUTH_CLIENT_TYPE = 'CONFIDENTIAL'` with
    `OAUTH_REDIRECT_URI` set to the edge `/oauth/callback` and `BLOCKED_ROLES_LIST` (ACCOUNTADMIN, ORGADMIN,
    SECURITYADMIN); with `OAUTH_CLIENT_PRIVATE_KEY` set it also registers the RSA public key for the client
    assertion. `--any-role` sets `OAUTH_ANY_ROLE_MODE = 'ENABLE'` and leaves `OAUTH_ROLE` unset.
  - **Client auth:** `OAUTH_CLIENT_PRIVATE_KEY` (RS256 client assertion) or
    `OAUTH_CLIENT_SECRET` (HTTP Basic, from `SYSTEM$SHOW_OAUTH_CLIENT_SECRETS`). The secret
    wins when both are set.
  - **Network policy:** token requests and Cortex calls with the issued token are checked
    against the **integration's** network policy (or the account's), never the user's, so
    the integration needs a policy that allows the SPCS egress ranges. The browser
    authorize step uses the user's policy. See [Network policies](#network-policies).
  - **Popup completion:** the callback holds the finished sign-in and its page posts a
    one-time code (valid 120 s) to `window.opener`, pinned to the edge origin. The extension
    accepts it only from the popup it opened and sends it with its sid to `/session/oauth`;
    only then is the sign-in usable. A sign-in finished from a link the extension did not
    open (a phished `/oauth/start` link) shows "Return to the app that started sign-in." and
    is never redeemable. This applies to `external-oauth` too.
  - After sign-in the admin ceiling (`/api/config`) is reloaded with the user token.
- **`local-pat` / `pat`:** the SPA mints an edge session at `/session/service` and sends
  only that. The edge attaches `X-Agents-Session` from its `TABLEAU_SHARED_SECRET` and drops
  any client value.
- **`keypair-service`:** JWTs use `iss` = `ACCOUNT.USER.SHA256:<fp>` and
  `sub` = `ACCOUNT.USER` (no fingerprint on `sub`). The Worker injects
  `TABLEAU_SHARED_SECRET` the same way as pat (a client `X-Agents-Session` is dropped).
  Build the SPA with `VITE_TABLEAU_AUTH_MODE=keypair-service`.

- **`external-oauth`:** the extension opens an Entra PKCE popup through the same
  broker as `snowflake-oauth`. The server validates the access token (RS256 signature,
  issuer, audience) and rejects the sign-in with 403 unless its `upn` equals the Tableau
  user the extension read from `TableauServerUsername`. That binding is a consistency check
  (the Tableau user comes from the browser); the Entra login is the real proof of identity.
  Tokens stay server-side; the browser holds only the opaque sid.

  **Identity.** Tableau `TableauServerUsername`, the Entra access-token `upn`, and the
  Snowflake user's `LOGIN_NAME` must be the same string. Guest (`#EXT#`) UPNs do not
  match a Tableau Cloud email. Missing `tableauUser` on `POST /oauth/init` is **400**.
  Create a Snowflake user whose `LOGIN_NAME` is the Entra UPN, grant `AGENTS_TABLEAU_USER`
  (and `USAGE` on the agent). Entra MFA/security defaults: use a Temporary Access Pass
  in the TAP box, not the password box.

  **Two Entra apps** (Entra is the only supported IdP):

  1. **Client** (`EXTERNAL_OAUTH_CLIENT_ID`): confidential web app, PKCE, redirect
     `https://<iframe edge host>/oauth/callback` (the Worker that serves the TREX, not a
     dedicated `*-extoauth` hostname unless that is the iframe).
  2. **Snowflake resource** (`EXTERNAL_OAUTH_AUDIENCE`, typically `api://<resource-app-id>`):
     expose delegated scope `session:role-any`, pre-authorize the client, admin-consent
     that scope, and add Access-token optional claim **`upn`**.

  The broker `jwtVerify`s `aud` against `EXTERNAL_OAUTH_AUDIENCE`. Entra
  `requestedAccessTokenVersion` **2** issues `aud` = the resource app **GUID**; version
  **1** issues `aud` = the App ID URI (`api://…`). A mismatch is popup **401 Token
  validation failed**. Prefer version **1** when the audience is `api://…`, or list both
  `api://<id>` and `<id>` on `EXTERNAL_OAUTH_AUDIENCE` and `EXTERNAL_OAUTH_AUDIENCE_LIST`.

  **SPCS.** The service EAI must include network rule `ENTRA_EGRESS`
  (`login.microsoftonline.com:443`, `login.microsoft.com:443`, `sts.windows.net:443`) or
  token exchange fails (`ENOTFOUND`). Cortex calls with the user token use the External
  OAuth **integration's** `NETWORK_POLICY` (else the account policy) against SPCS NAT;
  attach the same ingress policy as snowflake-oauth. See [Network policies](#network-policies).

  Security integration:

  ```sql
  CREATE SECURITY INTEGRATION tableau_external_oauth
    TYPE = EXTERNAL_OAUTH ENABLED = TRUE EXTERNAL_OAUTH_TYPE = AZURE
    EXTERNAL_OAUTH_ISSUER = 'https://sts.windows.net/<tenant-id>/'
    EXTERNAL_OAUTH_JWS_KEYS_URL = 'https://login.microsoftonline.com/<tenant-id>/discovery/v2.0/keys'
    EXTERNAL_OAUTH_AUDIENCE_LIST = ('api://<snowflake-resource-app-id>')
    EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = ('upn')
    EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'login_name'
    EXTERNAL_OAUTH_ANY_ROLE_MODE = 'ENABLE'
    NETWORK_POLICY = <ingress-policy>;
  ```

  If the integration already exists without a policy:

  ```sql
  ALTER SECURITY INTEGRATION tableau_external_oauth SET NETWORK_POLICY = <ingress-policy>;
  -- rollback: ALTER SECURITY INTEGRATION tableau_external_oauth UNSET NETWORK_POLICY;
  ```

  Set `EXTERNAL_OAUTH_ISSUER`, `EXTERNAL_OAUTH_CLIENT_ID`, `EXTERNAL_OAUTH_AUDIENCE` and
  `OAUTH_REDIRECT_URI` (see `.env.example`). Default scope is
  `<audience>/session:role-any offline_access`.

```mermaid
sequenceDiagram
  participant Spa as ExtensionSPA
  participant Edge as Worker
  participant Spcs as TableauSPCS
  participant Sf as Snowflake
  Spa->>Edge: POST /session/service (allow-listed Origin)
  Edge-->>Spa: X-Edge-Session (origin-bound, 1 h)
  Spa->>Edge: GET /api/threads with X-Edge-Session
  Edge->>Spcs: SPCS_PAT plus X-Agents-Session from Worker secret
  Spcs->>Sf: service PAT from compute-pool NAT
```

The diagram is the Path A `local-pat` hop. In `snowflake-oauth` the SPA posts its sid to
`/session/oauth` instead; the edge mints the session only once the broker reports the
sign-in done, and forwards the sid as `X-User-Access-Token` on each `/api` call.

### Edge session

`/api/config` (GET/HEAD), `/oauth/*` and `/healthz` need no session. Every other `/api`
call carries `X-Edge-Session`, an encrypted JWE keyed by `EDGE_SESSION_SECRET` (a different
key derivation from the Teams edge, so a session from one cannot open on the other).

| Route | Modes | Mints when | Lifetime |
| --- | --- | --- | --- |
| `POST /session/oauth {sid}` | `snowflake-oauth`, `external-oauth` | the broker poll reports `done` (409 while pending, 410 for an unknown sid) | the Snowflake token's lifetime, at most 1 h |
| `POST /session/service` | `pat`, `local-pat`, `keypair-service` | the `Origin` is in `ALLOWED_ORIGIN` (not `null`) | 1 h |

The other mode's route answers 409. The SPA re-mints on any 401. A 404 from `/session/*`
means no edge is in front (e.g. `vite dev` straight against the server); the SPA then falls
back to sending the sid itself.

**Honest scope.** Tableau Extensions give the extension no identity token. In the service
modes the session proves only that the caller sent an allow-listed `Origin` header; it
expires within an hour, and every session dies when `EDGE_SESSION_SECRET` is rotated. It
does not identify the Tableau user. The OAuth modes are the per-user option.

**Service modes have no caller authentication.** A browser cannot forge `Origin`, but curl
or any script can send any value, so the Origin check is not access control: anyone who can
reach the edge can mint a service session and use the service identity's agents and data.
With `TABLEAU_EDGE_SESSION=optional` (the default) they do not even need the session. Put a
service-mode edge behind Cloudflare Access or an IP allowlist (for example your Tableau
Server egress or Tableau Cloud's published IP ranges), set `TABLEAU_EDGE_SESSION=required`,
and keep the service role least-privilege (only what every viewer of the dashboard may see),
or use an OAuth mode.

**Rollout.** `TABLEAU_EDGE_SESSION` is `optional` by default: a sessionless `/api` call is
still forwarded (a pre-session SPA build sends the sid itself, and the edge still attaches
the shared secret in the service modes). Once the new SPA is deployed:

1. Confirm `EDGE_SESSION_SECRET` is on the edge (a missing secret makes `required` answer 500).
2. On real Tableau Desktop, confirm the extension's `POST /session/*` carries a real `Origin`
   (not `null`); the session routes refuse `Origin: null`.
3. Set `TABLEAU_EDGE_SESSION=required`, run `set-edge-secrets.sh`, then `deploy-edge.sh`.
   Sessionless `/api` calls now get 401 before any credential is attached.

## 5. Network modes

`public`, `hybrid` and `privatelink`. Setup, host mode, policies and failures are in
[tableau-private-connectivity.md](tableau-private-connectivity.md) (shared steps in
[private-connectivity.md](../private-connectivity.md)).

### Network policies

Each hop is checked against a **different** policy. Loosening the wrong one does nothing.
Never edit the account policy.

| Hop | Caller IP Snowflake sees | Policy checked | Fix |
| --- | --- | --- | --- |
| Edge → SPCS ingress (`SPCS_PAT`) | Cloudflare egress; Node edge: its host or PrivateLink IP | PAT user's | `set-svc-network-policy.sh --apply` ([T7](tableau-troubleshooting.md#t7-incoming-request-with-iptoken-is-not-allowed-cloudflare)) |
| Container → Cortex, `pat` / `keypair-service` | Compute-pool NAT `/24` | PAT user's | Same script with `--nat-cidr` ([spcs-nat.md](../spcs-nat.md), [T8](tableau-troubleshooting.md#t8-network_policy_blocked-spcs--cortex-nat)) |
| Container → `/oauth/token-request`, and Cortex with the user token (`snowflake-oauth`) | SPCS egress ranges | **Integration's**, else the account's. The user's policy is ignored | `create-oauth-integration.sh` attaches `AGENTS_TABLEAU_INGRESS_POLICY` (or `--network-policy`); add the NAT `/24` to it ([T9](tableau-troubleshooting.md#t9-sign-in-502-invalid_client-snowflake-oauth)) |
| Browser → `/oauth/authorize` (`snowflake-oauth`) | The user's browser IP | Signing-in user's, else the account's | The user's policy must allow the browser IP |
| Container → Cortex (`external-oauth`) | SPCS egress (e.g. `153.45.19.x`) | **External OAuth integration's**, else the account's. The mapped user's policy is not the lever | Same `ALTER SECURITY INTEGRATION … SET NETWORK_POLICY` ([T10](tableau-troubleshooting.md#t10-network_policy_blocked-after-entra-sign-in-external-oauth)) |

Rules:

- Allow a `/24` or the published ranges, not a single IP. Never `0.0.0.0/0`, never a private `10.x`.
- A blocked token request comes back as `invalid_client`, not as a network error. Rule out
  network policy before suspecting the client id or secret.
- Attaching a policy to a security integration, user or account is an account-level change.
  Back up the current value first, and keep the rollback next to it.

**Diagnose.** `INFORMATION_SCHEMA.LOGIN_HISTORY` needs a current database and looks back at
most 7 days:

```sql
USE DATABASE AGENTS_TABLEAU_APP_DB;
SELECT event_timestamp, user_name, client_ip, reported_client_type, first_authentication_factor,
       is_success, error_code, error_message
FROM TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY(
  TIME_RANGE_START => DATEADD('day', -6, CURRENT_TIMESTAMP()), RESULT_LIMIT => 200))
WHERE user_name = '<USER>'
ORDER BY event_timestamp DESC;

SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER <USER>;
DESCRIBE SECURITY INTEGRATION <integration>;   -- NETWORK_POLICY row
DESCRIBE NETWORK POLICY <policy>;              -- compare client_ip to ALLOWED_IP_LIST
```

Calls from the container show SPCS egress IPs (`153.45.x` in one AWS EU account; yours
will differ).

**Fix for `snowflake-oauth` and `external-oauth`.** Allow the egress ranges on the
**security integration** (Snowflake OAuth or External OAuth). Do not edit the account
policy. For External OAuth, `LOGIN_HISTORY` is the **mapped** Snowflake user
(`reported_client_type = SQL_API`, `error_code = 390422`) from the compute-pool NAT; [spcs-nat.md](../spcs-nat.md)
shows how to read the NAT `/24` from those rows and the service log.

```sql
SELECT SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES();   -- CIDRs plus an expiry
CREATE NETWORK POLICY <policy> ALLOWED_IP_LIST = ('<egress-cidr>', '<egress-cidr>');
ALTER SECURITY INTEGRATION <integration> SET NETWORK_POLICY = <policy>;
-- rollback:
-- ALTER SECURITY INTEGRATION <integration> UNSET NETWORK_POLICY;
-- DROP NETWORK POLICY <policy>;
```

To test without touching a real user's policy, sign in as a dedicated test user that has its
own user policy allowing the browser IP. That policy can be the same one, if you add the
browser IP to it.

**Maintenance.** The egress ranges carry an expiry. Re-run
`SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()` before then and update `ALLOWED_IP_LIST`. Cloudflare
also publishes changes to its ranges; re-run `set-svc-network-policy.sh --apply` when they move.

## 6. Admin ceiling

The admin ceiling sets `allowSummaryData`, `maxSummaryRows`, `allowWriteback`, and
allowed write-back kinds. The dashboard author's configure dialog cannot exceed those
values. Write-back is **off by default**. Once the ceiling allows it, a zone whose author has
not saved any write-back kinds gets every kind the ceiling allows.

**Path A (`apps/tableau/.env`):**

| Variable | Default | Notes |
|---|---|---|
| `TABLEAU_ALLOW_SUMMARY_DATA` | `true` | Set `false` to disable summary data |
| `TABLEAU_MAX_SUMMARY_ROWS` | `500` | Clamped to 1–10,000 |
| `TABLEAU_ALLOW_WRITEBACK` | `false` | Only `true` or `1` enables write-back |
| `TABLEAU_WRITEBACK_KINDS` | all four | Comma-separated: `applyFilter`, `clearFilter`, `changeParameter`, `selectMarks`. Unknown values are dropped |

`TABLEAU_ADMIN_CEILING` (a JSON string with the same four fields, e.g.
`{"allowSummaryData":true,"maxSummaryRows":500,"allowWriteback":true,"writebackKinds":["applyFilter"]}`)
overrides the individual variables when it parses. Restart the server after changes.

**Path B (Native App):** use the wizard's Admin ceiling tab, which writes the same JSON
to the `CONFIG.ADMIN_CEILING` secret (seeded with `allowWriteback:false`).

## 7. Native App (Path B)

Path B packages the server as a Snowflake Native App (`apps/tableau/native-app/`) with a Streamlit setup wizard. The full
provider, consumer, wizard, edge and teardown steps, and the `TBN*` failures, are in
[tableau-native-app.md](tableau-native-app.md). Path B is untested end to end. Release with the `snow app` commands in
[B.1](tableau-native-app.md#b1-deploy); `scripts/native-app-release.sh` accepts only `teams` ([TBN1](tableau-native-app.md#tbn1-native-app-releasesh-tableau-prints-usage)).

## 8. Verify

Run the read-only checks after every install or roll:

```bash
bash apps/tableau/scripts/validate-env.sh [--live]                              # before
TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> CONN=<snow connection> bash apps/tableau/scripts/smoke-test.sh # after
```

`--live` also curls the edge `/healthz` and runs read-only Snowflake checks: the connection's account, `USAGE` on
`DEFAULT_AGENT_FQN` and the endpoint role for `AGENTS_TABLEAU_USER`, no secret grants on it, a user network policy on
`AGENTS_TABLEAU_SVC`, and service `READY`. The smoke test checks service `READY` only with `CONN` or `SERVICE` set.

Then open the extension in a dashboard. A healthy install shows the agent picker, a composer that accepts a question and a streamed
answer. If the zone is blank or shows an error banner, go to [tableau-troubleshooting.md](tableau-troubleshooting.md).


## 9. Operations

- **Rotate the shared secret:** `apps/tableau/scripts/rotate-secret.sh --shared` (then restart the service and redeploy the tab).
- **Roll a new image:** `apps/tableau/scripts/deploy-spcs.sh` (digest-pinned `ALTER SERVICE`, spec read-back, smoke test).
- **Change the auth mode, OAuth keys or ceiling:** edit `.env`, `fill-dev-secrets.sh`, then `deploy-spcs.sh --respec`.
- **Rotate the ingress PAT:** `mint-svc-pat.sh --replace --apply`, then `set-edge-secrets.sh` and `deploy-edge.sh --no-build`.
- **Edge secrets / deploy:** `set-edge-secrets.sh`, `deploy-edge.sh` (fails on a placeholder `SPCS_VPC_SERVICE_ID` under privatelink).
- **Verify:** `validate-env.sh [--live]` before, `CONN=<snow connection> smoke-test.sh` after.

## 10. Tear down

Use the [tableau-teardown](../../skills/tableau-teardown/SKILL.md) skill. It has two cases.

**Run stack** (made by `e2e-stack.sh <mode> up --run <ID>`):

```bash
bash apps/tableau/scripts/teardown.sh <mode> plan --run <ID>           # read-only: exists/missing per object
bash apps/tableau/scripts/teardown.sh <mode> down --run <ID> --yes --purge-overlays
bash apps/tableau/scripts/teardown.sh <mode> plan --run <ID> --verify  # exits 1 if anything is left
```

It refuses a name without the E2E marker, a protected long-lived name and an account mismatch.
It removes the run's Cloud workbook and safe-list entry, Worker, service, OAuth integration or
keypair user and role, secrets schema and manifest. The run's `.env.e2e.<mode>-<ID>` overlay is kept for the
live e2e projects unless `--purge-overlays`. It leaves the image repo, compute pool, ingress policy and PATs.
`--shared` also drops the NOGRANT/BLOCKED test principals, their network policies
(`AGENTS_TABLEAU_E2E_BLOCK_POLICY`, `AGENTS_TABLEAU_OAUTH_POLICY`) and the `AGENTS_TABLEAU_E2E_AUTH`
authentication policy. Every network policy is dropped with `detach_and_drop_policy`: it is first unset from
the `AGENTS_TABLEAU_*` users that carry it, and any other holder stops the drop.

**Long-lived install.** Confirm `CURRENT_ACCOUNT_NAME()` first, then in order:
1. Cloud: `publish-workbook.py --delete <name>`, then `site-extensions.py remove --yes --edge <url>`.
2. Node edge: stop and remove the container and its SQLite volume.
3. Worker (optional): `npx wrangler delete --name agents-embed-tableau` from `packages/tableau-edge`.
4. Drop the service (SYSADMIN).
5. ACCOUNTADMIN: drop `AGENTS_TABLEAU_OAUTH` and the `AGENTS_TABLEAU_OAUTH_*` / `AGENTS_TABLEAU_EXTOAUTH*`
   integrations (an integration's network policy blocks the policy drop), and remove the service PAT if you are
   retiring the install.
6. Detach and drop the policies. `bash apps/tableau/scripts/teardown.sh <mode> plan --shared --drop-ingress-policy`
   lists them, and `down --yes --shared --drop-ingress-policy` unsets each from the `AGENTS_TABLEAU_*` users
   (`AGENTS_TABLEAU_SVC` too) before dropping it. It also removes that mode's long-lived e2e stack, if any.
7. Before dropping `AGENTS_TABLEAU_USER`, back up its grants (agents, warehouses, the sample data), then drop the
   role, `AGENTS_TABLEAU_SVC`, the pool, EAI and `AGENTS_TABLEAU_APP_DB`:

   ```bash
   bash scripts/role-grants.sh save --host tableau --exclude-db AGENTS_TABLEAU_APP_DB
   ```

   After a re-install (bootstrap re-creates the role), restore them with
   `bash scripts/role-grants.sh replay --host tableau`. The backup is `apps/tableau/.teardown/AGENTS_TABLEAU_USER.sql`
   (gitignored, 0600).
8. Path B: `cd apps/tableau/native-app && snow app teardown --cascade --force --no-interactive`, then check
   `SHOW APPLICATIONS` (a "does not own any application object" message does not mean it is gone).

Keep Cortex agents, Teams objects, and `apps/tableau/.env`.

## Appendix A. Security model

- The browser never holds the service PAT, the shared secret or a Snowflake/IdP token. It
  holds an opaque sid whose sha256 handle keys the server-side session, and an encrypted
  edge session; on `/api` it sends only the edge session. Login is bound to the starting browser by a
  ticket plus an HttpOnly cookie.
- The edge allows only the exact `ALLOWED_ORIGIN` list (and its own origin). Tableau Cloud
  tenant hosts are **not** wildcard-allowed: set `ALLOWED_ORIGIN` to your pod origin.
- Write-back is default-deny: allowed kinds = admin ceiling intersected with the author's
  settings. Actions auto-run once per message; system parameters are blocked.
- **Service modes are origin-gated only.** `keypair-service`, `pat` and `local-pat` mint a
  session for any caller whose `Origin` is on the allowlist, and every such session acts as
  the one service user. The Origin check is not access control: anyone who can reach the
  edge can use the service user's grants. Put the edge behind Cloudflare Access or an IP
  allowlist, keep the service role least-privilege, or use an OAuth mode.
- `local-pat`/`pat` refuse `NODE_ENV=production` or a non-loopback bind unless
  `ALLOW_INSECURE_AUTH_MODE=1`. `keypair-service` is production-capable: it needs
  `TABLEAU_ALLOW_KEYPAIR=1`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY`, and a 32+ char
  `TABLEAU_SHARED_SECRET`. The edge injects that secret as `X-Agents-Session` for
  `pat`, `local-pat`, and `keypair-service`, and drops any client value.

## Appendix B. Auth-mode e2e

Live Tableau Cloud coverage for `snowflake-oauth`, `external-oauth`, `keypair-service`,
and `pat` lives in `apps/tableau/e2e`. Each mode has its own SPCS service, Worker, and
workbook. `local-pat` is loopback-only and is not in the matrix.

```bash
# Print SQL and commands (no live changes)
bash apps/tableau/scripts/e2e-stack.sh snowflake-oauth plan
# Create that mode's stack after review
bash apps/tableau/scripts/e2e-stack.sh snowflake-oauth up --yes
# Per-mode Playwright (needs apps/tableau/.env.test plus .env.e2e.<mode>)
E2E_AUTH_MODE=pat npx playwright test --config apps/tableau/e2e/playwright.config.ts --project=auth
bash apps/tableau/e2e/run-e2e.sh matrix
```

`e2e-stack.sh` writes gitignored `apps/tableau/.env.e2e.<mode>` from `.env`. Its shared test users
`AGENTS_TABLEAU_E2E_NOGRANT` and `AGENTS_TABLEAU_E2E_BLOCKED` get the `AGENTS_TABLEAU_E2E_AUTH` authentication policy
(password and OAuth); NOGRANT's network policy `AGENTS_TABLEAU_OAUTH_POLICY` is created from `E2E_RUNNER_IP` when
missing. Restore sample workbook placeholders before committing. Tear down a run with
`teardown.sh <mode> down --run <ID> --yes --purge-overlays` (see [§ 10](#10-tear-down)); that leaves the shared image
repo and compute pool.

Popup and IdP-negative cases that Playwright skipped are a local checklist
(`temp/tableau-auth-matrix-manual.md`, gitignored), not part of the published
docs. The 2026-11-16 live pass table lives there.
