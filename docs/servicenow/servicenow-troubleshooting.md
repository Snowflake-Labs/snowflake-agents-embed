# ServiceNow troubleshooting

Failures you can hit while installing or using Snowflake Agents for ServiceNow (Unofficial). Install steps are in
[servicenow-install.md](servicenow-install.md). The Worker is `agents-embed-servicenow` (or `EDGE_WORKER_NAME`); run Wrangler
from `packages/servicenow-edge`. `<scope>` below is your rendered scope (`SERVICENOW_SCOPE`).

Sign-in errors in the chat panel name the failing step and, when there is one, the HTTP status (for example *(HTTP 403)*).
Match the text below to the entry.

## How the edge gates requests

- The bridge page `x_<scope>_chat.do` frames `<edge>/embed/?inst=<instance origin>`. The SPA asks the bridge for a JWT over
  postMessage (`getJwt`); the bridge calls `POST /api/<scope>/agents/jwt`, which signs it with `sn_auth.GlideJWTAPI`. The bridge
  pins both origins and each request times out after 15 s.
- `/session/jwt` (`external-oauth`), `/session/oauth` (`snowflake-oauth`) and `/session/service` (`pat`, `keypair-service`,
  `local-pat`) need a same-origin call from `/embed/` and a `parentOrigin` listed in `ALLOWED_ORIGIN`, and answer 409 when the
  edge runs another auth mode. They mint an encrypted edge session bound to that origin.
- `/api/*` needs a valid `X-Edge-Session` whose origin is still allowed; the edge then attaches `SPCS_PAT`. `/api/token` always
  answers 404. `/oauth/*` exists only in `snowflake-oauth`.

## How to read this section

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails.
- [2. After install](#2-after-install-errors-in-the-chat): the page loads, but sign-in, a chat or an action fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, **Cause**, **Fix**, and **Verify** where a check
exists. Most install errors are a wrong value in `apps/servicenow/.env`: fix it and re-run the same script. After any
`set-edge-secrets.sh`, run `deploy-edge.sh`.

> **Redact before you screenshot.** Never capture `SPCS_PAT`, `SERVICENOW_SHARED_SECRET`, `EDGE_SESSION_SECRET`,
> `SERVICENOW_OAUTH_CLIENT_SECRET`, a JWT, a `sid`, a ServiceNow session cookie or a HAR dump. Blur the instance name and the
> Snowflake account.

## 1. During install: script and deploy errors

<a id="n1"></a>
### N1. `401 User is not authenticated` from the instance REST API

**Symptom.** A script or `curl` with the admin username and password gets 401, though the same password works in the browser.

**Cause.** New PDIs block REST basic auth unless the user has `snc_basic_auth_api_access`, and an API Access Policy can require
another method ([KB3139928](https://support.servicenow.com/kb?id=kb_article_view&sysparm_article=KB3139928)). An admin still on the
forced change-password page (`login_cpw.do`) also fails.

**Fix.** Use the OAuth client the scripts expect ([install § 1.1](servicenow-install.md#11-get-a-test-instance-pdi) step 5). Sign in
once at `/login.do` and set the new password if asked. Stop after a few failed attempts: repeated failures can lock the account.

<a id="n2"></a>
### N2. `401 access_denied` (`server_error`) from `/oauth_token.do`

**Symptom.** `validate-env.sh --live`, `deploy-sn.sh` or `now-sdk install` cannot get a token.

**Cause.** The client credentials grant is off instance-wide, or the Application Registry entry has no OAuth application user, is
inactive, or uses another grant.

**Fix.** Set `glide.oauth.inbound.client.credential.grant_type.enabled` to `true` (type `true | false`). Open the registry entry:
it must be *OAuth Client Credentials Grant*, active, with an **OAuth application user**. Check `SERVICENOW_OAUTH_CLIENT_ID` and
`_SECRET` for pasted spaces.

**Verify.** `validate-env.sh --live` reports the token as OK.

<a id="n3"></a>
### N3. `now-sdk install` fails with a user or permission error

**Symptom.** The build succeeds but the install is refused, or names the user type.

**Cause.** The OAuth application user lacks `admin`, or its `sys_user` **Identity Type** is not **Human**; the SDK installer
requires a human admin.

**Fix.** Set both on the user named in the Application Registry entry, then re-run `deploy-sn.sh`.

<a id="n4"></a>
### N4. `now-sdk build` errors in a `.now.ts` file

**Symptom.** `Node kind "StringKeyword" is not allowed in Fluent files`, `ForOfStatement`, `Unsupported statement`, or a record
whose script reads `Symbol(CallExpressionShape)` after install.

**Cause.** Fluent files are a static DSL: no type annotations, loops or helper calls, and scripts must be literal strings.

**Fix.** Write each record and script out literally. Check the build output (`dist/app/update/*.xml`) for `Symbol(` before
installing.

<a id="n5"></a>
### N5. `Keys file is out-of-date`

**Symptom.** `now-sdk build --frozenKeys` (CI, `deploy-sn.sh`) fails.

**Cause.** A Fluent change added or changed a `Now.ID` without the regenerated `src/fluent/generated/keys.ts`.

**Fix.** Run `npx now-sdk build` in `apps/servicenow/sn-app` and commit `keys.ts` with the change. Never edit it by hand.

<a id="n6"></a>
### N6. Scope errors: `Scope name ... must start with vendor prefix` or more than 18 characters

**Symptom.** `deploy-sn.sh` or `validate-env.sh` refuses `SERVICENOW_SCOPE`.

**Cause.** The scope must start with `x_<glide.appcreator.company.code>_` and be at most 18 characters.

**Fix.** Read the code (System Properties, `glide.appcreator.company.code`) and set `SERVICENOW_SCOPE=x_<code>_sfagents`, or a
shorter suffix if it exceeds 18 characters. Never commit the rendered scope.

<a id="n7"></a>
### N7. `docker not found` or the Docker API is unreachable

**Symptom.** `deploy-spcs.sh` stops before building.

**Fix.** Start Docker Desktop (or the daemon) and re-run. On Apple silicon the script builds `linux/amd64` with buildx.

<a id="n8"></a>
### N8. `already exists. Drop --create` or `does not exist. First deploy: ... --create`

**Symptom.** `deploy-spcs.sh`, `deploy-edge.sh`, `set-edge-secrets.sh` or `deploy-sn.sh` refuses to run.

**Cause.** The scripts never create or replace a resource without the matching flag.

**Fix.** Add `--create` for a first deploy, drop it for updates. `deploy-sn.sh` also needs `--update` to change a property that
already has a value.

<a id="n9"></a>
### N9. `service did not reach READY` or the container restarts

**Symptom.** `deploy-spcs.sh` times out; `SHOW SERVICE CONTAINERS IN SERVICE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN` shows restarts.

**Cause.** An arm64 image, a missing secret, or a config error (`SERVICENOW_SHARED_SECRET must be set and at least 32 characters`,
`SERVICENOW_AUTH_MODE "keypair-service" requires SERVICENOW_ALLOW_KEYPAIR=1`, `Missing required environment variable`).

**Fix.** Read the log (`SYSTEM$GET_SERVICE_LOGS('AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN', 0, 'agents-sn-app', 100)`); fix the named
key with `fill-secrets.sh --apply --restart` or the live spec.

<a id="n10"></a>
### N10. `setup-cert.sh` fails, or `JWT provider or Snowflake account URL is not configured`

**Symptom.** The script stops, or sign-in fails with HTTP 500 from `/api/<scope>/agents/jwt`.

**Cause.** `keytool` or `openssl` is missing, the keystore upload was refused, or `x_<scope>.jwt_provider` or
`x_<scope>.snowflake_account_url` is empty. `POST jwt_keystore_aliases answered HTTP 403` with *aborted by Business Rule 'Validate
key size in key store on insert'* means the keystore record is not a Java Key Store: the JWT Keys validator accepts only
`sys_certificate.type` `key_store` (JKS) or `bcfks_key_store`, with `key_source=sys_certificate` and `signing_algorithm=rsa_256`.
`setup-cert.sh` sets these; an older run may have left a `trust_store` record named *Snowflake Agents (x_<scope>)*: delete it and
re-run.

**Fix.** Install the tools and re-run `setup-cert.sh`; run `deploy-sn.sh --update` to set `snowflake_account_url`. Check that the
JWT provider record exists and points at the JWT keys record. If the provider exists and only `x_<scope>.jwt_provider` is empty
(`setup-cert.sh` ran before the app was installed, or an install reset it), run `setup-cert.sh --link`: it sets the property
without a new key. `deploy-sn.sh --create` does the same when it finds the property empty. `setup-cert.sh` refuses a second run
while *Snowflake Agents (x_<scope>)* exists; pass `--link` or `--rotate`.

<a id="n11"></a>
### N11. `Worker "agents-embed-servicenow" was not found`, or `SPCS_VPC_SERVICE_ID is unset or a placeholder`

**Fix.** First deploy: `set-edge-secrets.sh --create` and `deploy-edge.sh --create`. For `hybrid` or `privatelink`, set the real
Workers VPC service id in `.env` ([servicenow-private-connectivity.md](servicenow-private-connectivity.md)).

<a id="n12"></a>
### N12. `assemble-assets: missing build output` or `Embed page not built` (HTTP 500 on `/embed/`)

**Cause.** The edge deployed without the SPA in `packages/servicenow-edge/dist/embed/`.

**Fix.** Re-run `deploy-edge.sh` (it builds the SPA and assembles), or by hand
`npm run build -w packages/servicenow && npm run assemble -w packages/servicenow-edge`.

## 2. After install: errors in the chat

<a id="n13"></a>
### N13. `The agent service refused this instance (HTTP 403).`

![Chat panel: The agent service refused this instance (HTTP 403)](images/servicenow-error-instance-refused.png)

**Cause.** The `parentOrigin` (the instance origin) is not in the edge's `ALLOWED_ORIGIN`, or the call did not come from the
edge's own `/embed/` page. A custom URL (for example `support.example.com`) is a different origin from `<name>.service-now.com`.

**Fix.** In the framed page's console run `location.ancestorOrigins` or check the `inst=` query on the iframe; put that exact
origin in `ALLOWED_ORIGIN`, then `set-edge-secrets.sh`, `deploy-edge.sh` and `fill-secrets.sh --apply --restart`.

<a id="n14"></a>
### N14. Chat sends but no answer; `390422` or `network_policy_blocked` in the service log

**Cause.** The mapped user's (or the service user's) network policy does not allow the SPCS NAT range
([SPCS NAT egress](../spcs-nat.md)).

**Fix.** Read the blocked IP from `LOGIN_HISTORY` or the service log (the script's dry run lists both as candidates); once it is
confirmed as the pool NAT, re-run `set-svc-network-policy.sh --nat-cidr <a.b.c.0/24> --apply` for `AGENTS_SN_SVC`. For a mapped user, a
Snowflake admin adds the /24 to that user's own policy. Never widen a real person's policy to make a test pass.

<a id="n15"></a>
### N15. `Snowflake did not accept your ServiceNow sign-in (HTTP 401).`

![Chat panel: Snowflake did not accept your ServiceNow sign-in (HTTP 401)](images/servicenow-error-sign-in.png)

**Symptom.** In `external-oauth`, the edge or Snowflake refuses the JWT. The service log may show 390303, 390318 or 390144.

**Cause.** One of: the edge's `SERVICENOW_JWT_PUBLIC_KEY`, `_ISSUER` or `_AUDIENCE` does not match the instance (`setup-cert.sh`,
`x_<scope>.jwt_issuer`, `x_<scope>.snowflake_account_url`); the token lives longer than 900 s or has under 60 s left (clock skew
over 30 s); a `jti` was reused; the integration's key, issuer or audience differ; or the `sub` (the user's `email`, `user_name` or
`employee_number`) is not a Snowflake `LOGIN_NAME`. `GlideJWTAPI` signs exactly the claims the scoped app passes (verified live), so
the token shape is not the cause. In `LOGIN_HISTORY`, `OAUTH_ACCESS_TOKEN` with error 390422 means the token was accepted and the
user's network policy refused the caller IP: see [N14](#n14).

**Fix.** Compare `setup-cert.sh --print` with the edge secret and `DESC SECURITY INTEGRATION AGENTS_SN_EXTOAUTH`. Check the
user's claim value against `SHOW USERS LIKE ...`. Keep `jwt_ttl_s` at 300.

<a id="n16"></a>
### N16. Auth mode differs between the edge, the container and the instance

**Symptom.** `The agent service is not set up for this sign-in method (HTTP 409).`, or `validate-env.sh --live` reports a mismatch.

**Fix.** Follow *Switching the auth mode* in [install § 5](servicenow-install.md#5-updates) for every side.

<a id="n17"></a>
### N17. `ServiceNow could not create a sign-in token: ...`

![Chat panel: ServiceNow could not create a sign-in token](images/servicenow-error-jwt.png)

**Cause.** `POST /api/<scope>/agents/jwt` failed. The text after the colon is the instance's reason: `JWT provider or Snowflake
account URL is not configured` ([N10](#n10)), `Your ServiceNow user has no email` (or the configured claim, [N25](#n25)),
`The JWT provider did not sign a token`, or an ACL error when the user lacks `x_<scope>.user`.

**Fix.** Fix the named setting; grant `x_<scope>.user`. System Logs show script errors from `SnowflakeAgentsService`.

<a id="n18"></a>
### N18. `ServiceNow did not answer the sign-in request.`

**Cause.** The bridge did not reply within 15 s: the SPA was loaded outside the bridge page, `inst` does not match the real
parent, or the bridge page failed before framing (see [N21](#n21)).

**Fix.** Open the chat through `x_<scope>_chat.do`, not `<edge>/embed/` directly. Reload the page.

<a id="n19"></a>
### N19. `The agent service is unavailable (HTTP 5xx).`

**Cause.** The edge cannot reach SPCS (wrong `SPCS_BASE` or `SPCS_PAT`, service suspended), `Proxy misconfigured: ...` (a missing
edge secret), or `Edge misconfigured` in `privatelink` without the VPC binding.

**Fix.** `smoke-test.sh` and `validate-env.sh --live` name the hop. Re-push the edge secrets and redeploy the edge.

<a id="n20"></a>
### N20. Blank frame or `refused to connect`

**Cause.** The edge's `frame-ancestors` does not list the framing origin (`ALLOWED_ORIGIN`, or a bad `SERVICENOW_FRAME_ANCESTORS`,
which falls back to `ALLOWED_ORIGIN`), or the instance has a `sys_response_header` CSP `frame-src` that omits the edge.

**Fix.** Check the browser console for the CSP message. Fix `ALLOWED_ORIGIN`, or add the edge origin to the instance's
`frame-src` header.

<a id="n21"></a>
### N21. The bridge page shows `Snowflake Agents is not available: ...` or `is not configured yet`

**Cause.** `GET /api/<scope>/agents/config` failed (no `x_<scope>.user` role, scoped app not installed) or `x_<scope>.edge_url`
is empty or not a bare https origin.

**Fix.** Grant the role; run `deploy-sn.sh --update` to set `edge_url` from `SERVICENOW_EDGE_URL`.

<a id="n22"></a>
### N22. The Snowflake Agents tab does not appear in the workspace, or shows no record context

**Cause.** The tab is a route on the SOW extension point *SOW - Record tabs left* plus a page variant; both install with the app.
It is missing when the app predates the tab, the workspace is not Service Operations Workspace, or the record is new (the
variant's condition is `controller.sowrecordctrl.inputs.inputSysId!=-1`). No record context means the bridge page could not read
`/now/<workspace>/record/<table>/<sys_id>` from the Workspace URL and the iFrame URL names no `table` and `sys_id`.

**Fix.** `deploy-sn.sh --update`, then reload the record. Check that `sys_ux_app_route` has *Snowflake Agents* with extension point
*SOW - Record tabs left* and that `sys_ux_screen` *Snowflake Agents Tab SOW* is active. A route on the older Record Page Tabs
element (`parent_macroponent_composition_element_id`) does not render on the current SOW record page. For other workspaces, see
[install § 4 step 10](servicenow-install.md#4-install-path-a): the iFrame height must be pixels.

<a id="n23"></a>
### N23. `The sign-in popup was blocked.`, `Could not start sign-in.` or `Sign-in expired.`

**Cause.** `snowflake-oauth` only. The browser or the iFrame blocks popups, `/oauth/init` failed (the server has no OAuth client:
`OAuth is not configured`), or the user did not finish sign-in within 10 minutes. If the popup stays open on "Return to the app that
started sign-in.", it lost its opener and could not post the one-time completion code back to the chat (valid 120 s), so the sign-in is never
used.

**Fix.** Allow popups for the instance; check `OAUTH_CLIENT_ID`, `OAUTH_REDIRECT_URI` (`<edge>/oauth/callback`) and the
integration's redirect URI. For the opener case, close the popup and sign in again from the chat.

<a id="n24"></a>
### N24. `You do not have access to that resource.` or `TOOL_NOT_ACCESSIBLE`

**Fix.** Grant `AGENTS_SN_USER` (or the `scp` role) `USAGE` on the agent, its database and schema, and its tools.

<a id="n25"></a>
### N25. `Your ServiceNow user has no user_name` (or `email`, `employee_number`)

**Cause.** The column named in `x_<scope>.jwt_user_claim` is empty on the user's `sys_user` record (HTTP 409).

**Fix.** Fill it with the user's Snowflake `LOGIN_NAME`, or switch the claim (`SERVICENOW_USER_CLAIM`, then `deploy-sn.sh --update`).

**After an upgrade, Snowflake rejects every user's token (no user with that login name).** The default claim changed from `email` to
`user_name`. If your Snowflake `LOGIN_NAME`s are emails, either change them, or set `SERVICENOW_USER_CLAIM=email` and run
`deploy-sn.sh --update`, but only after a write ACL on `sys_user.email` (admin only) or SSO, LDAP or SCIM stops users editing their
own email ([install § 4 step 9](servicenow-install.md#4-install-path-a)).

<a id="n26"></a>
### N26. `This action is not enabled here.` or `Action "<kind>" is not allowed.`

![Chat panel: Action "updateField" is not allowed](images/servicenow-error-writeback-denied.png)

**Cause.** The kind is not in the page's `kinds` ∩ `x_<scope>.writeback_kinds`, or not in the server ceiling.

**Fix.** Add it to every layer that should allow it ([install § 9](servicenow-install.md#9-write-back-and-admin-ceiling)).

<a id="n27"></a>
### N27. `This action is turned off on this instance` (HTTP 403)

**Cause.** `x_<scope>.allow_writeback` is `false`, or the kind is not in `x_<scope>.writeback_kinds`. The action log has a
`refused` row.

**Fix.** An `x_<scope>.admin` sets the properties.

<a id="n28"></a>
### N28. `Not applied: "<field>" can't be changed here. Updatable fields: ...` or `This field cannot be changed here`

**Cause.** The field is not in the page's `updatable` list or in `x_<scope>.updatable_fields` for the table.

**Fix.** Add it to both. The JSON must map table names to arrays, for example `{"incident":["urgency","impact"]}`. On ITSM incidents `priority` is calculated from impact and urgency, so list those rather than `priority`.

<a id="n29"></a>
### N29. `Not applied: records can't be created in "<table>" here.` or `Records cannot be created in this table here`

**Fix.** Add the table to the page's `create` list and to `x_<scope>.create_tables`.

<a id="n30"></a>
### N30. `Not applied: there is no current record.` or `Record not found`

**Cause.** The page passed no `table` and `sys_id`, or the user cannot read the record.

**Fix.** Bind `table` and `sys_id` ([N22](#n22)); on a portal, use a page whose URL carries them (for example `?id=ticket`).

<a id="n31"></a>
### N31. `You cannot ...`, `The update was rejected` or `The insert was rejected`

**Cause.** `GlideRecordSecure` refused the write (ACL), or a business rule or data policy aborted it.

**Fix.** Expected when the user lacks the right; check the field ACLs and business rules on the table. The action log shows the
refusal.

<a id="n32"></a>
### N32. `Only https links can be opened.` or `openUrl needs a valid https URL.`

**Fix.** Expected for http, `javascript:` or credentialed URLs.

<a id="n33"></a>
### N33. `openRecord` or `openList` replaces the whole workspace

**Cause.** By design: the bridge page navigates the top window. A wrong workspace path means the `ws` (or `portal`) parameter is
not set on the page.

**Fix.** Set `ws=<workspace path>` (default `sow`) or `portal=<suffix>` (default `esc`) on the bridge URL.

<a id="n34"></a>
### N34. The PDI is hibernating, offline or gone

**Symptom.** Requests return a sign-in or wake page, or the instance URL no longer resolves.

**Fix.** Wake it from the developer portal. A reclaimed PDI cannot be restored: request a new one and re-run
[install § 1.1](servicenow-install.md#11-get-a-test-instance-pdi), `deploy-sn.sh --create` and `setup-cert.sh`. Schedule
`pdi-keepalive.sh` weekly.

<a id="n35"></a>
### N35. Every `/api/*` call through the edge answers 403 after a successful sign-in

**Symptom.** `/session/jwt` (or `/session/service`) returns 200, then `/api/threads`, `/api/config` and `/api/agents` return 403,
and the chat never shows the composer.

**Cause.** Either body tells you which:
- `{"error":"Forbidden origin"}` from the container: its `ALLOWED_ORIGINS` secret is not the edge origin. The chat page is served
  by the edge, so its API calls come from `SERVICENOW_EDGE_URL`, not from the instance.
- `ERROR_FORBIDDEN ... Insufficient privileges to use <endpoint>` from SPCS ingress: the PAT's role lacks the service's endpoint
  role.

**Fix.** `fill-secrets.sh --apply --restart` (it writes the edge origin), and
`GRANT SERVICE ROLE AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SN_USER` as SYSADMIN
(`deploy-spcs.sh --create` does this on a new install). A sessionless `/api/config` answering 401 with a JSON `"error"` body is
normal in `external-oauth` and `snowflake-oauth`; a 401 with `"responseType":"ERROR_UNAUTHORIZED"` is the ingress refusing the PAT.

<a id="n36"></a>
### N36. An app upgrade reset `x_<scope>.jwt_provider` or the write-back properties

**Symptom.** After `deploy-sn.sh --update`, sign-in fails with *JWT provider ... is not configured*, or write-back is off again.

**Cause.** `now-sdk install` re-applies the app's property records with their defaults, even those marked `first install`.

**Fix.** `deploy-sn.sh --update` snapshots every `x_<scope>.*` value before the install and restores what it reset; re-run it if an
older copy of the script did the upgrade, or set the value again (`setup-cert.sh --link` for the provider; System Properties for the
rest).

<a id="n37"></a>
### N37. `run-atf.sh`: `Scheduled test/suite execution is disabled`

**Symptom.** `POST /api/sn_cicd/testsuite/run` answers 400.

**Cause.** New instances turn off test execution (`sn_atf.runner.enabled`) and scheduled suites (`sn_atf.schedule.enabled`), which the
CI/CD API needs; the platform refuses the second until the first is on.

**Fix.** `run-atf.sh --enable-atf` sets both, in that order. Do this on test instances only.

<a id="n38"></a>
### N38. `deploy-sn.sh --e2e-users`: `role snc_internal not found on the instance`

**Cause.** `snc_internal` exists only with the Explicit Roles plugin. Current scripts skip it with a warning; the employee e2e user
needs only `x_<scope>.user` to open the portal chat.

<a id="n39"></a>
### N39. `cannot tell whether x_<scope> is installed on https://...: sys_scope answered HTTP 403 and sys_app HTTP 403`

**Symptom.** `deploy-sn.sh` or `teardown.sh` stops before it installs or removes anything.

**Cause.** The OAuth client's user (`SERVICENOW_OAUTH_CLIENT_ID`, or `SERVICENOW_USERNAME`) cannot read `sys_scope` or `sys_app`, so
the script cannot tell an installed app from a missing one. It reads `sys_scope` first and falls back to `sys_app`.

**Fix.** Give that user the `admin` role (normal on a PDI), or a table read ACL on `sys_scope` or `sys_app` for one of its roles.

## 3. Diagnostics (not errors)

| Where | What |
|---|---|
| Chat sign-in message | The failing step and HTTP status ([§ 2](#2-after-install-errors-in-the-chat)) |
| Browser console on the bridge page | CSP violations, postMessage origin mismatches, `/api/<scope>/agents/*` responses |
| `x_<scope>_action_log` | Every write-back attempt: kind, record, outcome, detail |
| Instance System Logs | Script errors from `SnowflakeAgentsService`, REST calls |
| `run-atf.sh` | The scoped app's own checks |
| `npx wrangler tail agents-embed-servicenow` | Edge status per request (no credentials logged) |
| Service log | `SYSTEM$GET_SERVICE_LOGS('AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN', 0, 'agents-sn-app', 100)` |
| `LOGIN_HISTORY` | 390422 and External OAuth failures per user |
