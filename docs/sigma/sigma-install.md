# Install: Snowflake Agents for Sigma Computing (Unofficial)

How to install the Sigma plugin host. It is a React SPA served by an edge Worker, a Sigma custom plugin that frames it, and an SPCS
backend that relays chat to Cortex. For the shared prerequisites, role model and SPCS concepts, read [install-guide.md](../install-guide.md)
first; this page covers only what Sigma changes.

The install is Path A only (scripts in `apps/sigma/`). **Native App: not supported**, and there is no Streamlit setup wizard: Sigma uses
SPCS plus an edge only. Live deploy and e2e touch shared Snowflake, Cloudflare and Sigma: ask before you run them.

> **Validation status (2026-11-28).** Unit, harness and local-edge suites cover the plugin, edge and server (`npm run e2e:sigma:pr`).
> On a live Sigma org with the [sample workbook](#sample-workbook): `external-oauth` passed the features and live projects (streamed
> answers, charts, tables, skills, MCP, history and live control write-back) through a `run-cycle.sh` stack; `keypair-service`
> passed setup, mocked, cloud, chat-live and live, and 8 of 9 features tests (F7 citations failed once, then skipped on re-runs
> because the agent returned no citations);
> `snowflake-oauth` passed `smoke-test.sh`. The screenshots on this page were captured under `keypair-service`
> ([docs capture](#appendix-b-e2e-and-docs-capture)). Still to be recorded: the `snowflake-oauth` live projects, which need a headed
> run where a person finishes the sign-in popup, and the `pat` live projects.
> **Not tested or supported:** Sigma mobile, workbooks embedded under a third-party origin (Sigma embedding), and regional or custom
> Sigma domains other than `app.sigmacomputing.com` and `*.sigmacomputing.com`. See [Platform constraints](#platform-constraints).

## Contents

1. [Extra prerequisites](#1-extra-prerequisites) and [Platform constraints](#platform-constraints)
2. [Install (Path A)](#2-install-path-a)
3. [Register the plugin and build the workbook (manual)](#3-register-the-plugin-and-build-the-workbook-manual), [Sample workbook](#sample-workbook)
4. [Auth modes and the edge session](#4-auth-modes-and-the-edge-session): [External OAuth (Entra)](#external-oauth-entra), [Edge session](#edge-session)
5. [Network modes and network policies](#5-network-modes-and-network-policies)
6. [Admin ceiling](#6-admin-ceiling)
7. [Verify](#7-verify)
8. [Operations](#8-operations)
9. [Tear down](#9-tear-down)

- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e and docs capture](#appendix-b-e2e-and-docs-capture)

## 1. Extra prerequisites

On top of [install-guide.md](../install-guide.md):

- **Sigma admin rights** on your org (Administration → Custom plugins), and an account that can create and edit workbooks.
  The live target in this repo's docs is the `snowflake-demos` org (`https://app.sigmacomputing.com/snowflake-demos`); substitute yours.
- **A Cloudflare account** with a Worker you can deploy (or the [self-hosted Node edge](../../skills/sigma-deploy-edge-node/SKILL.md)).
- **Docker** for the SPCS image, `snow` (Snowflake CLI), Node 20+ and `npx wrangler`.
- Browser **popups allowed** for the edge origin. Sign-in runs in a popup.
- The edge must be reachable over public https from the user's browser: Sigma and the browser stay public in every network mode.

### Platform constraints

- **Iframe.** The plugin is an SPA served by the edge and framed by Sigma. The edge sends `frame-ancestors` for the Sigma origins
  ([Edge session](#edge-session)); a policy that omits the framing origin leaves the element blank
  ([SG15](sigma-troubleshooting.md#sg15-plugin-blank-or-blocked-in-sigma)). The plugin's API calls go to its own (edge) origin.
- **Popup sign-in.** In the OAuth modes, sign-in opens a popup from a click in the plugin. Users must allow popups for the edge origin
  ([SG19](sigma-troubleshooting.md#sg19-sign-in-popup-blocked)).
- **No host identity.** Sigma gives a plugin no identity token. `CurrentUserEmail()` (or any user value bound into the plugin) is a hint
  only and is never used for authorization. The OAuth modes are the per-user option; the service modes share one Snowflake identity.
- **Storage.** The sign-in sid is kept in `sessionStorage` and falls back to memory where the iframe has none. Chat threads live on the
  server, so a new tab or reload in the OAuth modes needs a fresh sign-in, and the service modes share the service user's history.
- **Public edge.** The viewer's browser calls the edge directly in every network mode ([§5](#5-network-modes-and-network-policies)).
- **Element width.** Give the plugin element at least about 320 px; narrower elements clip the composer.
- **Mobile, Sigma embedding and other Sigma domains: not tested, not supported.**

## 2. Install (Path A)

All scripts read only `apps/sigma/.env`. Copy `apps/sigma/.env.example` to `apps/sigma/.env` (untracked, `chmod 600`) and fill the
required block. Invoke the scripts with `bash`; they are not executable. `snow -c <conn>` goes after the subcommand.

Names the scripts create (all `AGENTS_SIGMA_*`):

| Object | Name |
|---|---|
| Database (schemas `PUBLIC`, `CONFIG`) | `AGENTS_SIGMA_APP_DB` |
| Image repository | `AGENTS_SIGMA_APP_DB.PUBLIC.IMAGE_REPO` |
| Compute pool | `AGENTS_SIGMA_APP_POOL` |
| External access integration (rules `SF_EGRESS`, `ENTRA_EGRESS`) | `AGENTS_SIGMA_EAI` |
| Role / service user | `AGENTS_SIGMA_USER` / `AGENTS_SIGMA_SVC` |
| Ingress network policy | `AGENTS_SIGMA_INGRESS_POLICY` |
| OAuth security integration | `AGENTS_SIGMA_OAUTH` |
| Service | `AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA` (container `agents-sigma-app`) |
| Worker | `agents-embed-sigma` (`EDGE_WORKER_NAME`) |

Set `SIGMA_EDGE_URL` to the Worker's public https URL before you start (`https://agents-embed-sigma.<subdomain>.workers.dev`
for the default name): the OAuth redirect URI and the smoke test derive from it before the Worker exists. Pages hosts (`pages.dev`) are
rejected. Every script below plans (or dry-runs) unless you pass `--apply`, and writes `.env` keys with `env_set` (mode 0600, never echoed).

1. **Bootstrap Snowflake** (ACCOUNTADMIN for the account-level objects; the script switches to SYSADMIN for the service owner).
   Review `apps/sigma/scripts/bootstrap-dev-spcs.sql`, then run it without templating:

   ```bash
   snow sql -c <conn> --enable-templating none -f apps/sigma/scripts/bootstrap-dev-spcs.sql
   ```

   Grant `USAGE` on the default agent (and its database and schema) to `AGENTS_SIGMA_USER`.

2. **Attach the ingress network policy** to `AGENTS_SIGMA_SVC` (never `SNOWFLAKE_USER`; the script refuses a user outside
   `AGENTS_SIGMA_*`). Dry run first, then apply:

   ```bash
   bash apps/sigma/scripts/set-svc-network-policy.sh            # dry run: prints the plan
   bash apps/sigma/scripts/set-svc-network-policy.sh --apply
   ```

   The first apply has the Cloudflare ranges only; the compute-pool NAT `/24` is added after the first Cortex call
   ([spcs-nat.md](../spcs-nat.md), [Network policies](#network-policies)).

3. **Mint the service PAT.** A PAT needs the user policy from step 2.

   ```bash
   bash apps/sigma/scripts/mint-svc-pat.sh            # plan
   bash apps/sigma/scripts/mint-svc-pat.sh --apply
   ```

   It mints `AGENTS_SIGMA_INGRESS_PAT` on `AGENTS_SIGMA_SVC` with `ROLE_RESTRICTION = 'AGENTS_SIGMA_USER'` and saves the `token_secret`
   as `SPCS_PAT` (and `SNOWFLAKE_PAT` when `SIGMA_AUTH_MODE` is `pat`). An existing `SPCS_PAT` is refused unless `--replace`, which
   removes the old token first.

4. **`snowflake-oauth` only: create the OAuth integration.**

   ```bash
   bash apps/sigma/scripts/create-oauth-integration.sh            # plan: prints the SQL
   bash apps/sigma/scripts/create-oauth-integration.sh --apply
   ```

   It creates `AGENTS_SIGMA_OAUTH` (confidential client, PKCE, refresh tokens) with `OAUTH_REDIRECT_URI = <SIGMA_EDGE_URL>/oauth/callback`,
   `PRE_AUTHORIZED_ROLES_LIST = ('AGENTS_SIGMA_USER')` and `OAUTH_ANY_ROLE_MODE = 'DISABLE'`, `BLOCKED_ROLES_LIST` (ACCOUNTADMIN, ORGADMIN,
   SECURITYADMIN) and `NETWORK_POLICY = AGENTS_SIGMA_INGRESS_POLICY` (`--network-policy <name>` for another), then saves
   `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI` and `OAUTH_ROLE`. `--any-role` leaves `OAUTH_ROLE` empty
   (`session:role-any`, `OAUTH_ANY_ROLE_MODE = 'ENABLE'`; the user's `DEFAULT_ROLE` must not be blocked). With `OAUTH_CLIENT_PRIVATE_KEY` set
   it registers the RSA public key instead; `OAUTH_CLIENT_SECRET` wins when both are set. An existing integration is refused unless
   `--replace`, which re-creates it with new credentials (every user signs in again).

5. **Seed the secrets schema.** `fill-dev-secrets.sh` writes `SIGMA_SHARED_SECRET`, `SNOWFLAKE_PAT`, `DEFAULT_AGENT_FQN`,
   `AGENT_ALLOW_LIST`, `ALLOWED_ORIGINS`, `SNOWFLAKE_ACCOUNT_NAME` and the `OAUTH_*` / `EXTERNAL_OAUTH_*` keys that are set into
   `AGENTS_SIGMA_APP_DB.CONFIG`. It applies by default, through a `mktemp` file removed by a trap, and never echoes a value. Re-run it after
   any secret change in `.env`.

   ```bash
   bash apps/sigma/scripts/fill-dev-secrets.sh
   ```

6. **Create the service** (Docker running):

   ```bash
   bash apps/sigma/scripts/deploy-spcs.sh --create
   ```

   It validates `.env` (`VALIDATE_FOR=spcs-create`, so an empty `SPCS_BASE` is a warning), renders
   [`service_spec.yml`](../../apps/sigma/service_spec.yml) for `SIGMA_AUTH_MODE` (that mode's secret mounts, `OAUTH_ROLE`, the admin ceiling
   from `.env`, CORS from `ALLOWED_ORIGIN`), checks every mounted secret exists, builds and pushes the image, runs `CREATE SERVICE` as SYSADMIN
   pinned to the pushed digest, grants `!ALL_ENDPOINTS_USAGE` to `AGENTS_SIGMA_USER` and `AGENTS_SIGMA_SVC`, and saves the ingress URL as
   `SPCS_BASE`. An older `SPCS_BASE` from a dropped service is replaced. `local-pat` is never rendered for SPCS; `pat` needs
   `ALLOW_INSECURE_AUTH_MODE=1`. The smoke test is skipped while the Worker does not exist yet. Confirm the logs show
   `listening on 0.0.0.0:3000 [snowflake-oauth]`.

   Later rolls: `deploy-spcs.sh` swaps only the image digest and the CORS origin list in the live spec. After a `.env` change to
   `SIGMA_AUTH_MODE`, the OAuth keys or the ceiling, run `fill-dev-secrets.sh` and then `deploy-spcs.sh --respec`, which re-renders the spec
   and runs `ALTER SERVICE … FROM SPECIFICATION`. That is also how a service created from `create-dev-service.sql` (which boots in
   `local-pat`) moves to its real mode; a plain roll warns when the live mode differs from `.env`.

7. **Edge deploy and secrets.** `set-edge-secrets.sh` needs `SPCS_BASE` (step 6) and an existing Worker, so create the Worker first.
   `deploy-edge.sh` builds the SPA with `VITE_SIGMA_AUTH_MODE` taken from `SIGMA_AUTH_MODE`. `set-edge-secrets.sh` generates
   `EDGE_SESSION_SECRET` if absent and uploads the Worker secrets (presence only is ever printed). After any `secret put`, always redeploy:
   warm isolates keep old values.

   ```bash
   bash apps/sigma/scripts/deploy-edge.sh --create --public
   bash apps/sigma/scripts/set-edge-secrets.sh
   bash apps/sigma/scripts/deploy-edge.sh --no-build --public
   ```

   The Worker name is `EDGE_WORKER_NAME` (default `agents-embed-sigma`), whatever `name` `wrangler.jsonc` carries.

8. **Smoke test** ([§ 7](#7-verify)) and then do the [manual Sigma steps](#3-register-the-plugin-and-build-the-workbook-manual). In the
   service modes the first chat turn may fail with 390422 until the pool NAT `/24` is on the policy: find it ([spcs-nat.md](../spcs-nat.md)),
   then `set-svc-network-policy.sh --nat-cidr <a.b.c.0/24> --apply`. A `snowflake-oauth` sign-in that fails with `invalid_client` is the same
   NAT missing from the integration's policy ([SG9](sigma-troubleshooting.md#sg9-sign-in-502-invalid_client-snowflake-oauth)).

## 3. Register the plugin and build the workbook (manual)

Sigma has no workbook file format to commit and the repo has no Sigma REST client, so **you** do these steps; the scripts never modify Sigma.

![Administration, Custom plugins, with the snowflake-agents-dev plugin registered](images/sigma-admin-custom-plugins.png)

1. **Add the plugin.** Administration → Custom plugins → Add. Name it `snowflake-agents-dev`. Production URL is `SIGMA_EDGE_URL`;
   Development URL is `http://localhost:5173` (the SPA dev server). The existing `snowflake-cowork` plugin is not touched.
2. **Build the test workbook.** A Superstore workbook with a table element, a text-list control `Region`, a date-range control
   `Order-Date`, a number-range control `Sales-Amount`, and the `snowflake-agents-dev` plugin element bound to them, with **Columns** picked
   (the data specs skip without rows). Paste its URL into `SIGMA_WORKBOOK_URL`. If your controls are named differently, set
   `SIGMA_E2E_DATE_CONTROL` and `SIGMA_E2E_NUMBER_CONTROL` in `.env.test`.
3. **Configure the plugin** in the editor panel (see below).
4. **Save a browser session for e2e** (only if you run the live specs): `bash apps/sigma/e2e/save-session.sh` once. It saves an SSO
   session to the gitignored `apps/sigma/e2e/.auth/sigma.json`. Rerun when it expires. Specs skip, not fail, when it is missing.

![The test workbook with the plugin element beside the bound table and controls](images/sigma-workbook-overview.png)

Editor panel fields:

| Field | Meaning |
|---|---|
| `source` | The workbook element whose data the agent reads |
| `columns` | Columns of that element to expose. Sigma sends rows only for the columns picked here: with none picked the agent gets the schema but no data rows |
| `targets` | Controls the agent may set or clear |
| `agent` | Agent FQN (limited by `AGENT_ALLOW_LIST`; an agent the backend does not list falls back to the default) |
| `includeData` | Send element rows to the agent as context |
| `maxRows` | Row cap, `min(author, 100, ceiling.maxSummaryRows)` |
| `writeback` | Let the agent set or clear the bound controls |
| `notes` | Free text for the agent |
| `theme` | Plugin colors |

The data context has the same shape as the Power BI preamble: columns with types, bound controls with values, notes, then CSV rows. It is
capped at the row limit, 16 KiB and 40 fields. With `includeData` off, or the ceiling disallowing it, only the schema is sent.

![The plugin's editor panel: source element, columns, target controls, agent and write-back](images/sigma-editor-panel.png)

### Sample workbook

[examples/superstore-360/sigma/README.md](../../examples/superstore-360/sigma/README.md) builds the reference workbook by hand on the
`SUPERSTORE` data: list controls `Region`, `Segment` and `Category`, an `Order Date` range control, a KPI, a bar chart and an orders table,
with the `snowflake-agents-dev` plugin element bound to them. The live e2e specs and the docs capture run against a workbook built this way.

## 4. Auth modes and the edge session

`SIGMA_AUTH_MODE` is read by the server (`packages/sigma-server/src/config.ts`) and baked into the SPA at build time as
`VITE_SIGMA_AUTH_MODE`. Changing it means `deploy-edge.sh` and `deploy-spcs.sh --respec`.

| Mode | Identity | Needs | Notes |
|---|---|---|---|
| `snowflake-oauth` (default) | The signing-in Snowflake user | Snowflake OAuth integration, `OAUTH_*` | Per-user. No host-user binding: Sigma provides no signed identity, so `CurrentUserEmail()` is a hint only |
| `external-oauth` | The Entra user, mapped to a Snowflake `login_name` | Two Entra apps, Snowflake External OAuth integration, `ENTRA_EGRESS` | Per-user. The Entra sign-in is the proof of identity |
| `keypair-service` | The service user | `SIGMA_ALLOW_KEYPAIR=1`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY`, `SIGMA_SHARED_SECRET` (32+ chars) | Production-capable. JWT `iss` is `ACCOUNT.USER.SHA256:<fp>`, `sub` is `ACCOUNT.USER` |
| `pat` | The service user | `SNOWFLAKE_PAT`, `SIGMA_SHARED_SECRET` (32+ chars) | Refused with `NODE_ENV=production` or a non-loopback bind |
| `local-pat` | The service user | `ALLOW_INSECURE_AUTH_MODE=1` | Loopback dev only. Refused in production; `deploy-spcs.sh` never renders it |

Any `SNOWFLAKE_PAT` requires `SIGMA_SHARED_SECRET` of 32 or more characters. In the three service modes the edge injects it as
`X-Agents-Session` and drops any client-supplied value; in the OAuth modes it never attaches it.

**OAuth popup flow.** The SPA posts `POST /oauth/init` (it may pass `sigmaUser`, never bound to the Sigma identity), then opens `/oauth/start`
with a user-gesture `window.open`, and Snowflake or Entra sign-in runs. The callback does not finish the sign-in by itself: it holds it and
returns a page that posts a one-time completion code (valid 120 s) to `window.opener`, pinned to the edge origin, then closes. The SPA accepts
the code only from the popup it opened, on the edge origin, and sends it with its secret sid to `/session/oauth`; the sign-in becomes usable
only when both match. A sign-in finished from a link that the plugin did not open (for example a phished `/oauth/start` link) shows "Return
to the app that started sign-in." and can never be redeemed. So the popup must keep its opener, and users must allow popups for the edge origin.

![The Snowflake sign-in popup opened from the plugin](images/sigma-signin-popup.png)

**No direct-mode fallback in production.** A production SPA build treats a 404 from `/session/*` as a failed sign-in (OAuth modes show the
sign-in prompt again; service modes show "Could not connect to the agent service"). It never falls back to sending the sid, or nothing, to the
backend itself. That fallback exists only in the Vite dev server and in builds with `VITE_SIGMA_ALLOW_DIRECT=1` (the e2e harness); never set it
for a deployed edge.

### External OAuth (Entra)

`external-oauth` uses two Entra apps:

1. **Client app** (SPA or confidential web): redirect URI `https://<edge host>/oauth/callback`.
2. **Snowflake resource** (`EXTERNAL_OAUTH_AUDIENCE`, typically `api://<resource-app-id>`): expose delegated scope `session:role-any`,
   pre-authorize the client, admin-consent that scope, and add the Access-token optional claim **`upn`**.

The broker validates `aud` against `EXTERNAL_OAUTH_AUDIENCE`. Entra `requestedAccessTokenVersion` 2 issues `aud` as the resource GUID;
version 1 issues the App ID URI (`api://…`). A mismatch is a popup 401 `Token validation failed`.

Set `EXTERNAL_OAUTH_ISSUER`, `EXTERNAL_OAUTH_CLIENT_ID`, `EXTERNAL_OAUTH_AUDIENCE`, optionally `EXTERNAL_OAUTH_CLIENT_SECRET` and
`EXTERNAL_OAUTH_SCOPE` (default `<audience>/session:role-any offline_access`). The service's EAI must include `ENTRA_EGRESS`
(`login.microsoftonline.com:443`, `login.microsoft.com:443`, `sts.windows.net:443`) or token exchange fails with `ENOTFOUND`. The security
integration needs `NETWORK_POLICY` (see [Network policies](#network-policies)):

```sql
CREATE SECURITY INTEGRATION AGENTS_SIGMA_EXTOAUTH
  TYPE = EXTERNAL_OAUTH ENABLED = TRUE EXTERNAL_OAUTH_TYPE = AZURE
  EXTERNAL_OAUTH_ISSUER = 'https://sts.windows.net/<tenant-id>/'
  EXTERNAL_OAUTH_JWS_KEYS_URL = 'https://login.microsoftonline.com/<tenant-id>/discovery/v2.0/keys'
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('api://<snowflake-resource-app-id>')
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = ('upn')
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'login_name'
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'ENABLE'
  NETWORK_POLICY = AGENTS_SIGMA_INGRESS_POLICY;
```

### Edge session

`/api/config` (GET/HEAD), `/oauth/*` and `/healthz` need no session. Every other `/api` call carries `X-Edge-Session`, an encrypted JWE keyed
by `EDGE_SESSION_SECRET` (issuer and salt `agents-embed-sigma-edge`, so a session from another host's edge cannot open here).

| Route | Modes | Mints when | Lifetime |
| --- | --- | --- | --- |
| `POST /session/oauth {sid}` | `snowflake-oauth`, `external-oauth` | the broker reports the sign-in done (409 while pending, 410 for an unknown sid) | the Snowflake token's lifetime, at most 1 h |
| `POST /session/service` | `pat`, `local-pat`, `keypair-service` | the `Origin` is in the allowlist (not missing, not `null`; else 403 `Forbidden origin`) | 1 h, bound to the origin |

The other mode's route answers 409. Both routes refuse a request with no `Origin` or `Origin: null` (403 `Forbidden origin`). A service
session is bound to the origin that minted it: a call carrying a different `Origin` is 401, and a call with no `Origin` is accepted only for a
same-origin read (`Sec-Fetch-Site: same-origin` from the edge's own origin). A 404 from `/session/*` means no edge is in front (the SPA dev
server straight against the backend). If
`EDGE_SESSION_SECRET` is missing both routes answer 500 `Proxy misconfigured: missing EDGE_SESSION_SECRET`. Request bodies are capped at
4096 bytes.

The origin allowlist is the edge's own origin plus `ALLOWED_ORIGIN` (comma-separated bare https origins; default
`https://app.sigmacomputing.com`). `http(s)://localhost` and `127.0.0.1` are allowed only when `SIGMA_ALLOW_LOCALHOST_ORIGIN=1` (dev only).

**Honest scope.** Sigma gives the plugin no identity token. In the service modes the session proves only that the caller sent an
allow-listed `Origin` header; it expires within an hour, and every session dies when `EDGE_SESSION_SECRET` is rotated. It does not identify
the Sigma user. The Origin check is not access control: curl or any script can send any `Origin`, so anyone who can reach the edge can use
the service identity. Put a service-mode edge behind Cloudflare Access or an IP allowlist (see [Appendix A](#appendix-a-security-model)).
The OAuth modes are the per-user option.

**Iframe policy.** The edge sends `Content-Security-Policy: frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com`.
`SIGMA_FRAME_ANCESTORS` (space-separated https origins) replaces that default. An invalid value falls back to the default, so a typo can
never widen the policy.

**Required by default.** `SIGMA_EDGE_SESSION` defaults to `required`: a sessionless `/api` call (other than the open routes above) gets 401
before any credential is attached, and a missing `EDGE_SESSION_SECRET` makes it 500 (the Node edge refuses to start). `optional`, which still
forwards a sessionless call, is a legacy opt-in for an old SPA build that does not mint sessions; `validate-env.sh` warns when it is set.
Remove it once the current SPA is deployed, then run `set-edge-secrets.sh` and `deploy-edge.sh`.

## 5. Network modes and network policies

`public`, `hybrid` and `privatelink` are selected by `NETWORK_MODE`. Setup, host mode, and failures are in
[sigma-private-connectivity.md](sigma-private-connectivity.md) (shared steps in [private-connectivity.md](../private-connectivity.md)).
Keep `SNOWFLAKE_HOST_MODE=account`; `internal` gives `395090`.

### Network policies

Each hop is checked against a **different** policy. Loosening the wrong one does nothing. Never edit the account policy or
`ACCOUNT_VPN_POLICY_SE`.

| Hop | Caller IP Snowflake sees | Policy checked | Fix |
| --- | --- | --- | --- |
| Edge → SPCS ingress (`SPCS_PAT`) | Cloudflare egress; Node edge: its host or PrivateLink IP | PAT user's | `set-svc-network-policy.sh --apply` ([SG7](sigma-troubleshooting.md#sg7-incoming-request-with-iptoken-is-not-allowed-cloudflare)) |
| Container → Cortex, service modes | Compute-pool NAT `/24` | PAT user's, same `AGENTS_SIGMA_INGRESS_POLICY` | Same script with `--nat-cidr` ([spcs-nat.md](../spcs-nat.md), [SG8](sigma-troubleshooting.md#sg8-network_policy_blocked-spcs--cortex-nat)) |
| Container → `/oauth/token-request`, and Cortex with the user token (`snowflake-oauth`) | SPCS egress ranges | **Integration's**, else the account's. The user's policy is ignored | `create-oauth-integration.sh` attaches `AGENTS_SIGMA_INGRESS_POLICY` (or `--network-policy`); add the NAT `/24` to it ([SG9](sigma-troubleshooting.md#sg9-sign-in-502-invalid_client-snowflake-oauth)) |
| Browser → `/oauth/authorize` | The user's browser IP | Signing-in user's, else the account's | The user's policy must allow the browser IP |
| Container → Cortex (`external-oauth`) | SPCS egress | **External OAuth integration's**, else the account's. The mapped user's policy is not the lever | Same `ALTER SECURITY INTEGRATION` ([SG10](sigma-troubleshooting.md#sg10-network_policy_blocked-after-entra-sign-in-external-oauth)) |

Rules:

- Allow a `/24` or the published ranges, not a single IP. Never `0.0.0.0/0`, never a private `10.x`.
- A blocked token request comes back as `invalid_client`, not as a network error. Rule out network policy before suspecting the client id or secret.
- Attaching a policy to an integration, user or account is an account-level change. Back up the current value first and keep the rollback next to it.
- `set-svc-network-policy.sh` builds `AGENTS_SIGMA_INGRESS_POLICY` from the Cloudflare IPv4 list **plus** the compute-pool NAT `/24`, and
  attaches it to `AGENTS_SIGMA_SVC` (`--user` must be an `AGENTS_SIGMA_*` user). It dry-runs first. After a 390422 the dry run prints
  each blocked IP as a candidate `/24` but does not add it; check it is the pool NAT ([spcs-nat.md](../spcs-nat.md) reads it from the 390422
  rows and the service log), then pass `--nat-cidr <a.b.c.0/24> --apply` (or `--allow-observed --apply`).

**Diagnose.** `INFORMATION_SCHEMA.LOGIN_HISTORY` needs a current database and looks back at most 7 days:

```sql
USE DATABASE AGENTS_SIGMA_APP_DB;
SELECT event_timestamp, user_name, client_ip, reported_client_type, first_authentication_factor,
       is_success, error_code, error_message
FROM TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY(
  TIME_RANGE_START => DATEADD('day', -6, CURRENT_TIMESTAMP()), RESULT_LIMIT => 200))
WHERE user_name = '<USER>'
ORDER BY event_timestamp DESC;

SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER AGENTS_SIGMA_SVC;
DESCRIBE NETWORK POLICY AGENTS_SIGMA_INGRESS_POLICY;   -- compare client_ip to ALLOWED_IP_LIST
DESCRIBE SECURITY INTEGRATION <integration>;           -- NETWORK_POLICY row
```

**Fix for the OAuth modes.** Allow the egress ranges on the **security integration**, not the account policy. For `AGENTS_SIGMA_OAUTH`
from `create-oauth-integration.sh` that is `AGENTS_SIGMA_INGRESS_POLICY` with the NAT `/24` added. For an integration made by hand:

```sql
SELECT SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES();   -- CIDRs plus an expiry
CREATE NETWORK POLICY <policy> ALLOWED_IP_LIST = ('<egress-cidr>', '<egress-cidr>');
ALTER SECURITY INTEGRATION <integration> SET NETWORK_POLICY = <policy>;
-- rollback:
-- ALTER SECURITY INTEGRATION <integration> UNSET NETWORK_POLICY;
-- DROP NETWORK POLICY <policy>;
```

**Maintenance.** The egress ranges carry an expiry; re-run `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()` before then and update
`ALLOWED_IP_LIST`. Cloudflare also publishes range changes; re-run `set-svc-network-policy.sh --apply` when they move.

## 6. Admin ceiling

The admin ceiling caps what workbook authors can enable: `allowSummaryData`, `maxSummaryRows`, `allowWriteback` and the write-back kinds.
The plugin's editor panel cannot exceed it. Write-back is default-deny: effective kinds = ceiling ∩ author toggle.

| Variable | Code default | Notes |
|---|---|---|
| `SIGMA_ALLOW_SUMMARY_DATA` | `true` | Only the string `false` disables summary data |
| `SIGMA_MAX_SUMMARY_ROWS` | `500` | Clamped to 1-10,000. The plugin also caps rows at 100 and 16 KiB |
| `SIGMA_ALLOW_WRITEBACK` | off | Only `true` or `1` enables it |
| `SIGMA_WRITEBACK_KINDS` | all | Comma-separated: `setControl`, `clearControl`. Unknown values are dropped |

`SIGMA_ADMIN_CEILING` (a JSON string with the same fields, e.g.
`{"allowSummaryData":true,"maxSummaryRows":500,"allowWriteback":true,"writebackKinds":["setControl"]}`) overrides the individual variables when
it parses. Apply changes with `deploy-spcs.sh --respec` (the ceiling keys are rendered into the spec from `.env`).

The shipped `.env.example` is **stricter** than the code defaults (`SIGMA_ALLOW_SUMMARY_DATA=false`, `SIGMA_MAX_SUMMARY_ROWS=100`,
`SIGMA_ALLOW_WRITEBACK=false`), so a fresh install starts closed. `deploy-spcs.sh --create` and `--respec` render these keys from `.env`
(write-back defaults to `false` when unset); a plain roll keeps the live spec's values.

Write-back uses a `sigma-action` fenced block with kinds `setControl` and `clearControl`, matched to a control by name, case-insensitively.
Actions auto-apply once per message with no confirm UI. The plugin writes by the control's bound ID (from the editor panel `targets`), not by
the name the agent used, and reports success when Sigma's variable update for that control arrives within 1.5 s (or, for a range, when Sigma
accepts it; see below). The other outcomes read:

- "Sent `<control>` to Sigma, but Sigma did not confirm the change. Check the control." (no reply and no update arrived)
- "Sigma refused the change to `<control>`: `<reason>`" (Sigma rejected the write)
- "`<control>` is not linked to a workbook control in the editor panel." (the target slot is empty)
- "`"<name>"` is not a control on this plugin." (no bound control has that name; the available names are not echoed into the chat)

How values travel (verified against live Sigma):

- **Dates** are sent as `YYYY-MM-DD`. Sigma replies "accepted" to a full ISO timestamp and then ignores it.
- **Ranges** are sent as `[min, max]`; an open bound is `""` (Sigma refuses `null`), and `clearControl` sends `["", ""]`.
- **Reading ranges.** Sigma delivers a range as `defaultValue: { type, min, max }` with no `value` field. A number range carries numbers;
  a date range carries epoch milliseconds, or `{ type: 'fixed', date: <ms> }` after a write. The preamble shows both as `YYYY-MM-DD`.
- **Accepted but not echoed.** Sigma answers every write with a set reply (an `error` there is a refusal). If it accepts a range write but
  sends no variable update, the plugin records the value it sent so the next turn's context carries it, and Sigma's next real update replaces
  it. A non-range write with no update still reports "did not confirm".

For the IDs, values and Sigma's reply, set `localStorage.sigmaDebug = '1'` in the plugin frame's console and reload; it logs to the console
only, with values reduced to type and count. See [SG14](sigma-troubleshooting.md#sg14-write-back-chip-missing-or-rejected).

![The plugin after write-back set the Region control to North and South](images/sigma-writeback-applied.png)

![Write-back: the agent sets the Region control and the workbook filters](images/sigma-writeback.gif)

## 7. Verify

Run the read-only checks after every install or roll:

```bash
bash apps/sigma/scripts/validate-env.sh [--live]                                   # before
SIGMA_EDGE_URL=https://<edge host> CONN=<snow connection> bash apps/sigma/scripts/smoke-test.sh  # after
```

`--live` also curls the edge `/healthz` and runs read-only Snowflake checks: the connection's account, `USAGE` on `DEFAULT_AGENT_FQN` and
the endpoint role for `AGENTS_SIGMA_USER`, no secret grants on it, a user network policy on `AGENTS_SIGMA_SVC`, and service `READY`.

`smoke-test.sh` checks `/healthz` and the SPA, that unauthenticated `/api/agents` is 401/403, that a foreign `Origin` is 403, CORS for `ALLOWED_ORIGIN`, the `frame-ancestors` CSP (and no localhost in it), HSTS, the `/api/token` 404 and traversal/oversize/junk-Bearer probes, `/oauth/start` with a bad ticket (400, or 404 when no broker), and service `READY` (only when `CONN` or `SERVICE` is set and `snow` is installed). It first waits up to `SMOKE_WAIT_S` seconds (default 120) for the edge; `ALLOWED_ORIGIN_PROBE` overrides the probed origin. It checks the PAT user's network policy only when `E2E_SERVICE_USER` is set, and the Entra v2 / `upn` claim only for `external-oauth` with `az` signed in. Then open the workbook with
the plugin: a healthy install shows the agent picker, a composer that accepts a question and a streamed answer. If the plugin is blank or
shows an error banner, go to [sigma-troubleshooting.md](sigma-troubleshooting.md).

![A ready plugin: agent picker and composer](images/sigma-plugin-ready.png)

![A streamed answer in the plugin](images/sigma-chat-answer.png)

## 8. Operations

- **Rotate the shared secret:** `bash apps/sigma/scripts/rotate-secret.sh --shared [--no-edge]`. It updates `.env`, the SPCS secret and the Worker; restart the service and redeploy the edge afterwards.
- **Roll a new image:** `bash apps/sigma/scripts/deploy-spcs.sh [--no-build] [-c <conn>]` (digest-pinned `ALTER SERVICE`, READY wait, spec read-back,
  smoke test). It runs `validate-env.sh` first.
- **Change the auth mode, OAuth keys or ceiling:** edit `.env`, `fill-dev-secrets.sh`, then `deploy-spcs.sh --respec`.
- **Rotate the ingress PAT:** `mint-svc-pat.sh --replace --apply`, then `set-edge-secrets.sh` and `deploy-edge.sh --no-build`.
- **Edge secrets then deploy:** `set-edge-secrets.sh`, then `deploy-edge.sh`. Always redeploy after a secret change. `deploy-edge.sh` fails on a
  placeholder `SPCS_VPC_SERVICE_ID` under `privatelink`.
- **Sync env:** `sync-env.sh [--force|--check] [--from <path>]` copies keys from the repo-root `.env` into `apps/sigma/.env` (and `.env.test`). It fills only absent or empty keys unless `--force`, and never prints values. A kept key that differs from the root `.env` prints as `drift`; after rotating a credential there, `--refresh=KEY[,KEY]` replaces only those keys. `SNOWFLAKE_USER` becomes `AGENTS_SIGMA_SVC` unless the root value is an `AGENTS_SIGMA_*` user (`SIGMA_SNOWFLAKE_USER` wins).
- **Service logs:**
  `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA', 0, 'agents-sigma-app', 400)`.

## 9. Tear down

Use the [sigma-teardown](../../skills/sigma-teardown/SKILL.md) skill. It has two cases.

**Run stack** (made by `e2e-stack.sh <mode> up --run <ID>`):

```bash
bash apps/sigma/scripts/teardown.sh <mode> plan --run <ID>            # read-only: exists/missing per object
bash apps/sigma/scripts/teardown.sh <mode> down --run <ID> --yes --purge-overlays
bash apps/sigma/scripts/teardown.sh <mode> plan --run <ID> --verify   # exits 1 if anything is left
```

It refuses a name without the E2E marker, a protected long-lived name and an account mismatch. It never touches `IMAGE_REPO`, the compute pool,
`AGENTS_SIGMA_SVC` or any PAT, nor the ingress policy unless `--drop-ingress-policy` (not with `--run`). The run's `.env.e2e.<mode>-<ID>`
overlay is kept for the live e2e projects unless `--purge-overlays`. `--shared` also drops the NOGRANT/BLOCKED test principals,
`AGENTS_SIGMA_E2E_BLOCK_POLICY` and the `AGENTS_SIGMA_E2E_AUTH` authentication policy. Every network policy is dropped with
`detach_and_drop_policy`: first unset from the `AGENTS_SIGMA_*` users that carry it; any other holder stops the drop. `--keep-worker` and
`-c <conn>` are the other flags.

**Long-lived install.** Confirm `CURRENT_ACCOUNT_NAME()` first, then in order:

1. Node edge: stop and remove the container (it keeps no state).
2. Worker (optional): `npx wrangler delete --name agents-embed-sigma` from `packages/sigma-edge`.
3. Drop the service as SYSADMIN: `DROP SERVICE IF EXISTS AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA`.
4. ACCOUNTADMIN: drop `AGENTS_SIGMA_OAUTH` and any external-oauth integration (an integration that names a policy blocks the policy drop),
   and remove the service PAT if you are retiring the install.
5. Detach and drop the policies: `bash apps/sigma/scripts/teardown.sh <mode> plan --shared --drop-ingress-policy` lists them, and
   `down --yes --shared --drop-ingress-policy` unsets each from the `AGENTS_SIGMA_*` users (`AGENTS_SIGMA_SVC` too) before dropping it. It also
   removes that mode's long-lived e2e stack, if any (`--keep-worker` keeps its Worker).
6. Before dropping `AGENTS_SIGMA_USER`, back up its grants, then drop the role, `AGENTS_SIGMA_SVC`, the pool, `AGENTS_SIGMA_EAI` and
   `AGENTS_SIGMA_APP_DB`:

   ```bash
   bash scripts/role-grants.sh save --host sigma --exclude-db AGENTS_SIGMA_APP_DB
   ```

   After a re-install (bootstrap re-creates the role), `bash scripts/role-grants.sh replay --host sigma` restores them. The backup is
   `apps/sigma/.teardown/AGENTS_SIGMA_USER.sql` (gitignored, 0600).
7. Sigma: remove the `snowflake-agents-dev` plugin element from workbooks and the custom plugin in Administration → Custom plugins by hand. The
   repo has no Sigma client and the scripts never modify Sigma.

Keep Cortex agents, the other hosts' objects and `apps/sigma/.env`.

## Appendix A. Security model

- The browser never holds the service PAT, the shared secret or a Snowflake/Entra token. It holds an opaque sid and an encrypted edge session;
  on `/api` it sends only the edge session.
- The edge allows only the exact `ALLOWED_ORIGIN` list and its own origin. Sigma tenant hosts are not wildcard-allowed for the API: set
  `ALLOWED_ORIGIN` to the origin that frames the plugin.
- Sigma provides no signed user identity. The OAuth modes are the per-user option; the service modes share one Snowflake identity.
- Write-back is default-deny (ceiling ∩ author), auto-runs once per message.
- **Service modes are origin-gated only.** `keypair-service`, `pat` and `local-pat` mint a session for any caller whose `Origin` is on the
  allowlist, and every such session acts as the one service user. A browser cannot forge `Origin`, but any script outside a browser can. The
  Origin check is therefore not access control: anyone who can reach the edge can use the service user's grants. Put the edge behind
  Cloudflare Access or an IP allowlist, keep the service role least-privilege (the agents and data you would show every viewer of the
  workbook), or use an OAuth mode.
- In `pat` and `keypair-service` the server refuses a browser-supplied `X-User-Access-Token` (401); only `local-pat` (loopback only) accepts it.
- A production SPA never falls back to direct mode (see [the popup flow](#4-auth-modes-and-the-edge-session)).
- `local-pat` and `pat` refuse `NODE_ENV=production` or a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`. `keypair-service` is
  production-capable but needs `SIGMA_ALLOW_KEYPAIR=1`.
- The PAT is minted with `ROLE_RESTRICTION`; per-user network policies stay restricted; never edit the account network policy.

## Appendix B. e2e and docs capture

Live coverage runs against the real Sigma app and needs the manual steps in [section 3](#3-register-the-plugin-and-build-the-workbook-manual)
(including a saved session). It touches shared Snowflake, Cloudflare and Sigma: ask first. Config lives in `.env.test` (see
`.env.test.example`: `SIGMA_WORKBOOK_URL`, `SIGMA_ORG_URL`, `SIGMA_EDGE_URL`, the range controls and the LLM judge keys). The
negative-case passwords and `E2E_RUNNER_IP` go in `.env`; the server live tests take `LIVE_SNOWFLAKE=1` from the shell. `e2e-stack.sh` gives
the shared test users `AGENTS_SIGMA_E2E_NOGRANT` and `AGENTS_SIGMA_E2E_BLOCKED` the `AGENTS_SIGMA_E2E_AUTH` authentication policy (password and
OAuth); NOGRANT carries `AGENTS_SIGMA_INGRESS_POLICY`, which must already exist (step 2).

```bash
npm run e2e:sigma:pr                                  # local harness, no live systems
bash apps/sigma/e2e/save-session.sh                   # once: saves apps/sigma/e2e/.auth/sigma.json (gitignored)
bash apps/sigma/e2e/run-cycle.sh <mode> --yes         # stack up, smoke, live specs, tear down throwaways, restore the Worker
```

`run-cycle.sh` tears down only throwaway resources, from a trap, including the run's overlay (`--purge-overlays`). The persistent workbook and plugin stay. Control changes are
viewing-session state that Sigma does not save, so there is nothing to reset. The run reuses the Worker the plugin points at
(`EDGE_WORKER_NAME`, default `agents-embed-sigma`) and restores it from `apps/sigma/.env` at the end. `pat` needs `SNOWFLAKE_PAT`.
Playwright output is `apps/sigma/e2e/.out`.

Useful knobs for a live run:

| Variable | Effect |
|---|---|
| `E2E_AUTH_MODE` | Auth mode overlay to load (`.env.e2e.<mode>`); default `snowflake-oauth` |
| `SIGMA_EDGE_URL` | The edge the registered plugin points at |
| `E2E_LOCAL_DIST=1` | Serve the plugin's static assets from `packages/sigma/dist` instead of the deployed edge, so plugin changes run without a redeploy. Rebuild first: `npm run build -w packages/sigma` |
| `E2E_SIGMA_DEBUG=1` | Turn on the plugin's `debug()` (IDs and shapes only) and echo its `[sigma]` lines to the test output |
| `SIGMA_E2E_DATE_CONTROL`, `SIGMA_E2E_NUMBER_CONTROL` | Names of the workbook's date-range and number-range controls (default `Order-Date`, `Sales-Amount`) |

In the OAuth modes every project runs `oauth-setup`, which completes the Snowflake OAuth popup from the saved SSO cookies. When the popup still asks for something (the skip reason names it), run the cycle headed (`PLAYWRIGHT_HEADED=1 bash apps/sigma/e2e/run-cycle.sh snowflake-oauth --yes`) and finish the popup once: the other projects reuse that sid for 3 hours on the same run edge (a cycle outlasts 20 minutes; Playwright opens a fresh browser window per project and test, which is expected). The plugin is usually under 700 px wide in a workbook, so New chat lives in its History drawer; the helpers click inside the plugin document because Sigma's chrome can swallow a real click. Without a sid the OAuth specs skip, so a cycle that reports PASS with most specs skipped did not test chat. The
harness (`npm run e2e:sigma:pr`) serves `packages/sigma/dist-harness`: rebuild it with `npm run build:sigma:harness` after plugin changes.

Entry points: `bash apps/sigma/e2e/run-e2e.sh pr|local|live [mode]|matrix [modes...]`, and `npm run e2e:sigma` (mocked and cloud projects)
or `npm run e2e:sigma:matrix`. See the [sigma-e2e](../../skills/sigma-e2e/SKILL.md) skill.

### Docs capture

The screenshots in `docs/sigma/images/` come from `apps/sigma/e2e/docs-capture.spec.ts`, run against the live test workbook as the saved
session. It needs `apps/sigma/e2e/.auth/sigma.json` (`save-session.sh`) and `.env.test`; without them every capture test skips. From the repo
root:

```bash
npx playwright test -c apps/sigma/e2e/playwright.capture.config.ts
SIGMA_CAPTURE_EDITOR=1 npx playwright test -c apps/sigma/e2e/playwright.capture.config.ts   # also the editor panel (needs edit rights)
```

- **Read-only towards Sigma.** Nothing is saved to the workbook; the write-back shot uses a scripted agent reply and a per-page ceiling
  override, and the run clears the control afterwards. The editor-panel shot enters Edit mode and leaves without saving.
- **Error states are mocked at the edge origin** (Playwright routes and an init script in the plugin frame): popup blocked, sign-in failed,
  IP not allowed, network policy, agent forbidden, blank plugin (CSP `frame-ancestors 'none'`), write-back not confirmed.
- **Masking.** Before each shot the spec replaces emails, Snowflake account and ingress hosts, the edge host and the Sigma org slug with
  placeholders in every frame it can reach. Cross-origin frames (the Snowflake sign-in page) are not masked: check those by eye.
- **GIF.** The live test records `apps/sigma/e2e/.auth/capture/live.webm` and writes the write-back window to `gif-marks.json`. Check the
  frames near the marks (they are wall-clock and can drift), then:

  ```bash
  bash scripts/docs/video-to-gif.sh apps/sigma/e2e/.auth/capture/live.webm docs/sigma/images/sigma-writeback.gif \
    --start <gifStart> --end <gifEnd> --crop W:H:X:Y
  ```

Review every image for tenant names, emails, tokens and account URLs before you commit it.
