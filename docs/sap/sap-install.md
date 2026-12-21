# SAP install guide

Path A only: you host the SPCS service and the edge. This guide covers the Fiori launchpad plugin and the object page section.
Work Zone is built but not live-tested (section 11); SAP GUI is built and its service is live-tested, but the GUI window itself is not (section 12; see the [status table](README.md#status)).

## Contents

1. Prerequisites
2. How it fits together
3. Install
4. Register the plugin in the launchpad
5. Object page section
6. Auth modes
7. Write-back and the three ceilings
8. Verify
9. Operate
10. Tear down
11. SAP Build Work Zone
12. SAP GUI

## 1. Prerequisites

- S/4HANA 2023 or later (on-premise or RISE private cloud), SAPUI5 1.120 or 1.136. See [sap-versions.md](sap-versions.md).
- A developer user on the SAP system with `S_DEVELOP` and ADT access (`SAP_DEPLOY_USER`). The scripts use ADT over HTTPS.
- An SPCS-capable Snowflake account, a Cortex agent, and a place for the edge (a Cloudflare Worker, or the Node edge image).
- An admin who can create a catalog and assign it to a role (Fiori Launchpad Designer, PFCG).
- Docker, Node 20+, Python 3.

## 2. How it fits together

1. The plugin (`ZSFAGENTS_UI`, a BSP) adds a header button and frames `<edge>/embed/?inst=<SAP origin>` in a panel.
2. The framed chat asks the plugin for a JWT over an origin-pinned postMessage bridge. The plugin calls the ICF service
   `/sap/bc/zsfagents/jwt`, which signs a 2-minute RS256 JWT for the logged-on user with the PSE `ZSFAGT`.
3. The edge verifies the JWT against the pinned certificate (`SAP_JWT_ISSUERS`), maps the user to a Snowflake login
   (`SAP_USER_MAP`, or the email with `SAP_MAP_EMAIL=1`), signs its own External OAuth token and seals it in an edge session
   bound to the SAP origin. Snowflake trusts the edge's JWKS.
4. The context (semantic object and key) comes from the launchpad; field values come from `/sap/bc/zsfagents/context`, which
   reads allowlisted CDS views under the user's authorizations (DCL applies).

The browser never holds a Snowflake token or the service PAT.

## 3. Install

Run from the repo root. Every script reads only `apps/sap/.env` and changes nothing that exists without a flag.

The SAP service can live in a different Snowflake account from your other hosts. Set **`SNOWFLAKE_CONNECTION`** in `apps/sap/.env`
to the `snow` connection for that account: every script's Snowflake call uses it (a `-c <conn>` flag overrides it), so nothing
lands in your default connection's account by mistake. Set `SAP_EDGE_URL` (the edge's https origin, Worker or custom domain) up
front too: `deploy-abap.sh` seeds it into `ZSFAGENTS_CFG`, and the External OAuth issuer and the ABAP JWT audience default to it.

```
cp apps/sap/.env.example apps/sap/.env && chmod 600 apps/sap/.env   # fill the required keys, SNOWFLAKE_CONNECTION, SAP_EDGE_URL
apps/sap/scripts/validate-env.sh
```

1. **Bootstrap Snowflake**, as ACCOUNTADMIN in that account (idempotent): database `AGENTS_SAP_APP_DB`, image repository, pool,
   egress rule and integration, the `CONFIG` secrets, role `AGENTS_SAP_USER` and service user `AGENTS_SAP_SVC`.

   ```
   snow sql -c <SNOWFLAKE_CONNECTION> -f apps/sap/scripts/bootstrap-snowflake.sql
   ```

2. **Mint the edge PAT**: `AGENTS_SAP_INGRESS_PAT` on `AGENTS_SAP_SVC` with `ROLE_RESTRICTION = 'AGENTS_SAP_USER'`, written to
   `SPCS_PAT` without being printed. It refuses when `SPCS_PAT` is already set unless `--replace`.

   ```
   apps/sap/scripts/mint-svc-pat.sh                 # plan
   apps/sap/scripts/mint-svc-pat.sh --apply
   ```

3. **Set the service user's network policy** `AGENTS_SAP_INGRESS_POLICY` (Cloudflare's ranges plus the SPCS NAT /24; Snowflake
   refuses the PAT without one). On a first install the NAT is unknown: apply now, and after the first chat fails with 390422
   re-run with `--nat-cidr` ([The SPCS egress NAT](../spcs-nat.md#find-the-nat-range)).

   ```
   apps/sap/scripts/set-svc-network-policy.sh      # dry run
   apps/sap/scripts/set-svc-network-policy.sh --apply
   ```

4. **Generate the edge secrets and the issuer key** into `.env` (`EDGE_SESSION_SECRET`, `SAP_SHARED_SECRET`, and in
   `external-oauth` `SAP_OAUTH_PRIVATE_KEY`). No Worker is needed yet and nothing is pushed:
   `apps/sap/scripts/set-edge-secrets.sh --generate-only`.

5. **Fill the container secrets** (`fill-secrets.sh` dry run lists the keys, never values; `--apply` writes them).

6. **`external-oauth`: create the External OAuth integration** `SAP_EDGE_OAUTH`, which trusts the edge's issuer key
   (`create-oauth-integration.sh` prints the SQL; `--apply` runs it). Grant `AGENTS_SAP_USER` to every mapped Snowflake user.

7. **Create the service**: `apps/sap/scripts/deploy-spcs.sh --create`. It builds and pushes the image, creates the service as
   SYSADMIN, grants its endpoint to `AGENTS_SAP_USER` and writes the ingress URL to `SPCS_BASE` (an empty `SPCS_BASE` or
   `SAP_JWT_ISSUERS` is only a warning here). If `SPCS_BASE` holds a different URL it stops and leaves it:
   `deploy-spcs.sh --no-build --update-env` replaces it. Its smoke test is skipped until the edge is deployed.

8. **Install the SAP side**: `apps/sap/scripts/deploy-abap.sh --create` (tables, classes, BSP, ICF node, signing PSE, roles,
   configuration), then `apps/sap/scripts/setup-pse.sh --write` to pin the signing certificate as `SAP_JWT_ISSUERS`.

9. **Deploy the edge**: `apps/sap/scripts/set-edge-secrets.sh --create`, then `apps/sap/scripts/deploy-edge.sh --create`.
   `set-edge-secrets.sh` refuses to push without `SAP_JWT_ISSUERS` in `external-oauth`.

10. **Re-run `deploy-abap.sh`** (no `--create`) once the edge is up. It redeploys the ABAP objects and the plugin and keeps every
    configuration row, so if `SAP_EDGE_URL` changed after step 8, change the `EDGE_ORIGIN` row in `ZSFAGENTS_CFG` yourself;
    `validate-env.sh --live` warns while they differ.

11. **Register the plugin** (§4) and assign the roles.

12. **Check**: `apps/sap/scripts/validate-env.sh --live` and `apps/sap/scripts/smoke-test.sh` (§8).

abapGit packaging is not provided; ADT deploy (`deploy-abap.sh`) is the install path.

`deploy-abap.sh` writes into the local package `$ZSFAGENTS` (no transport). To use a transportable package, set
`SAP_ABAP_PACKAGE` and run it with a user that can create the package. It never changes an existing configuration row.

`deploy-abap.sh --create` creates the signing PSE `ZSFAGT` (an existing one is kept). Run `setup-pse.sh` after it to pin the certificate.

Assign the roles: `ZSFAGENTS_USER` (can use the assistant) to your users, `ZSFAGENTS_ADMIN` to those who change the
configuration. `SAP_ROLE_USERS` and `SAP_ROLE_ADMINS` in `.env` seed the first assignments.

## 4. Register the plugin in the launchpad

The launchpad loads a shell plugin from a `Shell-plugin` target mapping in a catalog that one of the user's roles includes.
Registering one needs a customizing transport, so it is an admin step, not part of the script.

**Try it first, without registering.** Log in as a user who has `ZSFAGENTS_USER`, open the browser console on the launchpad and run:

```js
sap.ui.require(["sap/ui/core/Component"], C =>
  C.create({ name: "zsfagents.ui", url: "/sap/bc/ui5_ui5/sap/zsfagents_ui", manifest: true, componentData: {} }))
```

The Snowflake Agents button appears in the shell bar until the page is reloaded. A 404 for `Component-preload.js` in the console is
harmless (UI5 loads the files one by one), and so are "icon is not registered" warnings (the button shows the stock `ai` icon).

![The Snowflake Agents panel docked beside the launchpad, opened from the sparkle button in the shell bar](images/sap-flp-panel.png)

**Register it for everyone:**

1. In the Fiori Launchpad Designer (`/UI2/FLPD_CUST`) create a catalog `ZSFAGENTS_CAT` (title *Snowflake Agents*). Use a customizing
   request you own; never reuse someone else's.
2. Add a target mapping: semantic object `Shell`, action `plugin`, application type *SAPUI5 Fiori App*, URL
   `/sap/bc/ui5_ui5/sap/zsfagents_ui`, SAPUI5 component `zsfagents.ui`, all device types, parameters `*=*`.
3. In PFCG open the role your users have (or `ZSFAGENTS_USER`), choose *Change*, and on the **Menu** tab use the **Launchpad Catalog**
   button to add `ZSFAGENTS_CAT`. Save, then on the **Authorizations** tab generate the profile (the role carries no authorization
   objects; the light only turns red after the menu change). On the **User** tab run *User Comparison*.

   ![PFCG role ZSFAGENTS_USER with the Launchpad Catalog node ZSFAGENTS_CAT on the Menu tab](images/sap-pfcg-role-menu.png)

   ![PFCG Authorizations tab after generating the profile: no authorization objects, profile status generated](images/sap-pfcg-profile.png)
4. Users log out and in again (roles are read at logon; a page reload is not enough). Only users with `ZSFAGENTS_USER` see the
   button: the plugin asks `/config` first and stays invisible on a 403.

## 5. Object page section

The launchpad plugin itself adds chat on `SalesOrder-display` (no adaptation of the host app): a Fiori
`ObjectPageSection` when that page is Fiori elements, or a left pane (30% of the canvas) beside SAP GUI
for HTML (VA03 on S/4). Hard-refresh the launchpad after a UI5 deploy so the BSP is not served from cache.

For a Fiori elements V4 app you own, you can still add a custom section in the app's manifest (an adaptation project or the app's own manifest):

```json
"sections": {
  "SnowflakeAgents": {
    "title": "Snowflake Agents",
    "template": "zsfagents.ui.section.ChatSection",
    "position": { "placement": "After", "anchor": "..." }
  }
}
```

Use `section/ChatSection.fragment.xml` as the fragment, binding `key` to the object's key and `semanticObject` to the object
type. It frames the same edge page and uses the same bridge, so write-back and context behave as in the launchpad.
The shipped section is 640px tall: set `position.placement` to `After` an anchor on the header or items so the chat sits
under the record, not above it.

## 6. Auth modes

`SAP_AUTH_MODE`:

| Mode | Identity |
|---|---|
| `external-oauth` (default) | Per user: the ABAP JWT, re-issued by the edge for Snowflake |
| `pat`, `keypair-service` | One shared Snowflake identity (`keypair-service` needs `SAP_ALLOW_KEYPAIR=1`); history is not per user |
| `local-pat` | Local development only |

There is no popup `snowflake-oauth` mode.

> **Warning: `pat` and `keypair-service` are not authenticated at the edge.** `/session/service` checks only the `Origin` and
> `Sec-Fetch-Site` headers and the `parentOrigin` in the body. Browsers set those, but any other HTTP client can send the same
> values, so anyone who can reach the edge can mint a session and use the shared Snowflake identity with every agent its role
> can reach, without an SAP login. `SAP_SHARED_SECRET` is added by the edge, so it does not stop outside callers. Origin checks
> stop other web pages from framing the chat; they are not access control. Use these modes only for pilots, and put the edge
> behind Cloudflare Access, an IP allowlist (your SAP users' egress ranges) or a private network. Prefer `external-oauth`.

**Mapping users.** In `external-oauth` the edge maps each verified SAP user to a Snowflake `LOGIN_NAME`. The JWT's `sid` and `cli`
claims must match its `iss` (`sap:<SID>/<client>`), so a system trusted in `SAP_JWT_ISSUERS` can sign only for its own users,
never for another system's `SAP_USER_MAP` keys or the `XSUAA/...` namespace.

> **Warning: prefer `SAP_USER_MAP` to `SAP_MAP_EMAIL=1`.** With `SAP_MAP_EMAIL=1`, a user with no map entry is mapped by the
> email address on their SAP user master, and users can usually change it themselves in SU3 (Own Data). A user who sets
> another person's address becomes that person in Snowflake. Turn it on only when users cannot change their email: lock the
> address fields in SU3 (for example with `S_USER_GRP` and the SU3 address customizing), or maintain addresses only through
> CUA, IdM or an SSO/SCIM provisioning flow that overwrites local edits. The same flag also gates the Work Zone (XSUAA) path,
> where the `email` claim is whatever the trusted identity provider asserts: enable it there only for an IdP that verifies
> and controls emails, never for one where users can self-register or edit their own address.

## 7. Write-back and the three ceilings

Writes are default-deny. A kind runs only if all three allow it:

1. **Edge and server:** `SAP_ALLOW_WRITEBACK` and `SAP_WRITEBACK_KINDS`.
2. **The SAP system:** table `ZSFAGENTS_CFG` (`WRITEBACK_ENABLED`, `WRITEBACK_KINDS`, `UPDATABLE_FIELDS`, `CREATE_OBJECTS`).
   `deploy-abap.sh` enables only the navigation kinds `openApp,openUrl,setFilter`.
   `UPDATABLE_FIELDS` is a comma-separated list of CDS field names (`PurchaseOrderByCustomer`). A qualified token
   (`SalesOrder.PurchaseOrderByCustomer`) is accepted but not required.
3. **The plugin or section:** its `allowedKinds` setting.

Launchpad navigation (`openApp`, `setFilter`) runs once automatically. `openUrl` waits for the user's Confirm click, and the
prompt shows the link and its host: text in a business object or in Snowflake data can carry a prompt injection that makes the agent build
a link to another site with data in its query string, so the user must see it first (leave `openUrl` out of the ceilings if users
do not need it). Writes (`addNote`, `updateField`, `createDraft`) wait for the user's Confirm click (the prompt for `createDraft`
lists every field and value), run in ABAP under the user's own authorizations (`AUTHORITY-CHECK`, or the released EML
business object), use a CSRF token and a request id that a repeat cannot reuse, and are logged in `ZSFAGENTS_LOG`.
`updateField` is limited to `PurchaseOrderByCustomer` on sales orders; `createDraft` creates a purchase requisition.
SAP's own business rules still apply and their message is returned to the user: on the test system a material in status
*Design* cannot be procured, a requisition needs a valuation price, and changing a sales order's customer reference put the
order into approval, after which SAP refused every further change to it (including undoing the first one). Test
write-back on an order you can afford to lock. The three ceilings only decide what may be attempted; SAP decides what succeeds.

The agent proposes the note and waits:

![The write-back chip in the panel asking for Confirm before adding a note to sales order 3974](images/sap-writeback-confirm.png)

After the click, ABAP saves the note under the user's own authorizations and the panel reports it:

![The panel after Confirm: Note added to SalesOrder 0000003974](images/sap-writeback-applied.png)

## 8. Verify

`smoke-test.sh` checks the edge, the ICF `/config` route (unauthenticated must be 401 or 403; skipped when `SAP_BASE_URL` is
unset) and, with `snow` installed and `SNOWFLAKE_CONNECTION` (or `CONN=<conn>`, or `SERVICE`) set, the service `READY`. The SAP
service can live in a different Snowflake account from your other hosts, so that connection must be the SAP service's account.
`deploy-spcs.sh` runs the smoke test with its own connection once the edge exists. It waits up to `SMOKE_WAIT_S` seconds (default
120) for a fresh edge. `validate-env.sh --live` probes `/api/config` same-origin; in `external-oauth` a 401 with a JSON `"error"` body
is the container answering without a user session (expected), while `"responseType":"ERROR_UNAUTHORIZED"` is the ingress refusing
the PAT. It also runs read-only Snowflake checks: the connection's account, that `AGENTS_SAP_USER` has the agent and the endpoint
and no secret grants, and that `AGENTS_SAP_SVC` has a network policy. A `000` from the ICF check that timed out means this
machine's egress IP is probably not on the SAP system's allowlist (the CAL system accepts only allowlisted IPs), or the system is
stopped ([troubleshooting](sap-troubleshooting.md#sap-cal-system-stopped)).

In a browser: log in as a user with `ZSFAGENTS_USER`, find
the Snowflake button next to Joule, open it, open a sales order and ask about it.

With a sales order open, the panel knows which order it is. The agent answers from the order in view and joins it with data from
Snowflake (here the sold-to party's name and the order's processing status):

![Display Standard Order 3974 in the launchpad with the Snowflake Agents panel answering about that order](images/sap-flp-context.png)

Charts render in the panel:

![A bar chart of net sales value by order type in the Snowflake Agents panel](images/sap-flp-chart.png)

The live specs (`npx playwright test --config apps/sap/e2e/playwright.config.ts --project=live`) need the `SFA_E2E_*` users:
`deploy-abap.sh --e2e-users`. They run only against a sandbox or CAL system.

## 9. Operate

- **Rotate the signing key:** delete the PSE `ZSFAGT` in STRUST, run `deploy-abap.sh --create` (it recreates the PSE), run `setup-pse.sh --write` (the old key stays
  listed until its 2-minute tokens expire), then `set-edge-secrets.sh`.
- **Rotate the service PAT** (90 days by default): `mint-svc-pat.sh --apply --replace` (removes the old token, writes the new
  `SPCS_PAT`), then `set-edge-secrets.sh` and `deploy-edge.sh`; the edge fails until the new token is pushed.
- **A new ingress URL** (the service was re-created): `deploy-spcs.sh --no-build --update-env`, then `set-edge-secrets.sh`.
- **Context fields:** table `ZSFAGENTS_CTX` lists the CDS views and fields the agent may read.
- **Audit:** table `ZSFAGENTS_LOG`.

## 10. Tear down

`apps/sap/scripts/teardown.sh` plans (the default, read-only) and with `down --yes` removes the edge Worker and the Snowflake
objects, through `SNOWFLAKE_CONNECTION` (or `-c`): service, pool, integrations, database, `AGENTS_SAP_SVC` and `AGENTS_SAP_USER`.

```
apps/sap/scripts/teardown.sh --drop-ingress-policy                  # plan
apps/sap/scripts/teardown.sh down --yes --drop-ingress-policy
```

- **Network policy.** `AGENTS_SAP_INGRESS_POLICY` is left in place unless you pass `--drop-ingress-policy`. A policy cannot be
  dropped while a user carries it, so the script first unsets it from `AGENTS_SAP_*` users that carry it as their own policy; any
  other user is reported and the drop stops there ([The SPCS egress NAT, Tear down](../spcs-nat.md#tear-down)).
- **Role grants.** Before it drops `AGENTS_SAP_USER` the script saves the role's grants outside `AGENTS_SAP_APP_DB` (agent,
  warehouse, users) to `apps/sap/.teardown/AGENTS_SAP_USER.sql` (gitignored, 0600); if that fails the role is kept. By hand it is
  `bash scripts/role-grants.sh save --host sap --exclude-db AGENTS_SAP_APP_DB`. After a re-install (§3), run
  `bash scripts/role-grants.sh replay --host sap`.
- **SAP system (`--abap`).** Also removes the `ZSFAGENTS` objects, the ICF nodes, the `SFA_E2E_*` users and the BSP. It does not
  delete the PFCG roles `ZSFAGENTS_USER` and `ZSFAGENTS_ADMIN`: `down` prints the step (PFCG, enter the role, *Role > Delete*,
  recorded in a transport request you own), checks again read-only and fails until both are gone. Re-run `down` after you delete
  them.

The catalog and role assignment from §4 are yours to remove.

## 11. SAP Build Work Zone

Built, **not live-tested** (no BTP subaccount has been used yet). Work Zone (Standard edition, on a BTP Cloud Foundry space)
gets the same header button and panel as the launchpad, plus a UI Integration Card for pages. Differences from the launchpad:

- **Navigation only.** There is no S/4 connectivity from BTP in v1, so no ICF service, no context field reads and no writes.
  The plugin and card fix the settings to `openApp`, `openUrl`, `setFilter`.
- **Identity** is the user's XSUAA token, not an ABAP-signed JWT. The managed approuter forwards it to the edge
  (`POST /session/xsuaa`, destination `sfagents-edge` with token forwarding). The edge verifies it against a pinned JWKS
  (`SAP_XSUAA_JWKS`, `SAP_XSUAA_ISSUER`, `SAP_XSUAA_AUDIENCE`, optional `SAP_XSUAA_SCOPE`), maps the user through
  `SAP_USER_MAP` under the key `XSUAA/<origin>/<USER_NAME>` (origin is the XSUAA `origin` claim, usually `sap.default`; with
  `SAP_MAP_EMAIL=1` the email claim is the fallback, only safe when the IdP controls emails, see [§ 6](#6-auth-modes)) and answers with a 60 second single-use handoff. The SPA exchanges it at
  `/session/jwt`, so everything after that is identical to the launchpad.
- Add the Work Zone origin (`https://<subdomain>.<region>.workzone.cloud.sap`, check the exact value in your site URL) to
  `ALLOWED_ORIGIN`.

Steps (you run these; they touch BTP, so none is part of the other scripts):

1. Fill `BTP_CF_API`, `BTP_CF_ORG`, `BTP_CF_SPACE` and `SAP_EDGE_URL` in `apps/sap/.env`, log in with `cf login`, and install
   `mbt` and the Cloud Foundry multiapps plugin.
2. `apps/sap/btp/deploy-btp.sh` builds `apps/sap/btp/mta.yaml` and runs `cf deploy`. It creates an XSUAA instance
   (`sfagents-uaa`, from `xs-security.json`), an HTML5 repository host, a destination instance with the edge destination
   and the two apps. The edge URL is rendered into a temporary extension descriptor.
3. `apps/sap/btp/deploy-btp.sh --refresh-keys --write` stores `SAP_XSUAA_JWKS` in `.env` and prints the issuer and client id to
   set as `SAP_XSUAA_ISSUER` and `SAP_XSUAA_AUDIENCE`. Then run `set-edge-secrets.sh`. Re-run `--refresh-keys` when SAP rotates
   the identity zone keys.
4. In the BTP cockpit, assign the role collection **Snowflake Agents User** to your users.
5. In Work Zone **Content Manager** (yours to do): refresh the content provider `sfagents_html5_apps_repo`, add the plugin and the
   card to a role (`workzone/CommonDataModel.json` lists what goes where), assign the role to the site and put the card on a
   page. Reload the site; the Snowflake button appears in the header.

The shared UI5 modules have one source, `apps/sap/abap/ui5/webapp`. `apps/sap/btp/sync-bridge.mjs` copies them into the plugin
and card before each build (the copies are untracked). Work Zone Standard edition and the HTML5 plugin type are described by SAP
and have not been verified against a live site here.

## 12. SAP GUI

Transaction `ZSFAGENTS_GUI` (report `ZSFAGENTS_GUI`) docks an HTML viewer in an SAP GUI for Windows window and opens the chat in it.
Needs SAP GUI 7.70 or later with the Edge (WebView2) browser control. **The service side is live-tested; the GUI window is not**
(see [sap-versions.md](sap-versions.md#sap-gui)).

How it works:

1. The report runs in the user's own SAP GUI session. It checks the `ZSFAGENTS_USER` role and issues a **single-use launch code**
   (60 seconds, only its SHA-256 is stored in `ZSFAGENTS_LCH`).
2. The viewer opens `<GUI_BASE_URL>/sap/bc/zsfagents_gui/page?code=...`. This ICF node is **anonymous** (service user
   `SFA_GUI_SVC`, type S, no profile) because the browser control has no SAP session. `page` spends the code (a reuse or an
   expired code gives 410, an unknown one 403) and returns the bridge page with an 8-hour GUI session token and a nonce CSP.
3. The page frames `<edge>/embed/?inst=<SAP origin>` and answers the same bridge (`init`, `getJwt`, `action`).
4. Everything that needs the user's authorizations goes back to the GUI session as a `SAPEVENT` (a hidden form POST): the JWT is
   signed there, field values are read there (DCL applies), and writes run there under `AUTHORITY-CHECK` or EML. The answer comes
   back through a 2-minute mailbox row in `ZSFAGENTS_LCH` that the page polls once and that is deleted when read.
   The anonymous service therefore cannot sign tokens, read business data or write.

Supported in the GUI: `openUrl` (opened in the front end's default browser, https only, after the user's Confirm click) and the Confirm-gated writes `addNote`,
`updateField`, `createDraft`, all under the same three ceilings as the launchpad (section 7). `openApp` and `setFilter` need the
Fiori launchpad and are not offered. Context is the object type and key typed on the report's selection screen (reading the
current GUI screen would need `sapgui/user_scripting`, which this install never changes).

Install: `deploy-abap.sh --create` creates the report, transaction, `ZSFAGENTS_GUI` node and `SFA_GUI_SVC` (a new random password on
every run, kept only in the node). `GUI_BASE_URL` in `ZSFAGENTS_CFG` is the SAP address the GUI machine reaches (seeded from
`SAP_BASE_URL`); it must be one of `ALLOWED_ORIGIN`. The embedded page script is generated from `apps/sap/abap/gui/gui.js` by
`apps/sap/scripts/lib/gen_gui_js.py` (`deploy-abap.sh` refuses a stale copy). The SAP GUI machine must trust the SAP certificate.

Verify: `apps/sap/abap/setup/verify-gui.abap` (run with `adt.py run`) checks the code, session, mailbox and write guards in ABAP,
and `npx playwright test --config apps/sap/e2e/playwright.config.ts --project=live -g "launch code|refused|60 seconds"` checks the
anonymous service over HTTP.
