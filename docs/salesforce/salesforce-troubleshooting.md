# Salesforce troubleshooting

Failures you can hit while installing or using Snowflake Agents for Salesforce (Unofficial). Install steps are in
[salesforce-install.md](salesforce-install.md). The Worker is `agents-embed-salesforce` (or `EDGE_WORKER_NAME`); run Wrangler
from `packages/salesforce-edge`.

Sign-in errors in the chat panel name the failing step and, when there is one, the HTTP status (for example *(HTTP 403)*).
Match the text below to the entry.

## How the edge gates requests

- The LWC `snowflakeAgentChat` frames the Visualforce page `SnowflakeAgents`. The page asks the LWC for a JWT over postMessage
  (`getJwt`); the LWC calls Apex, which signs it with certificate `SnowflakeAgentsCert`. The bridge pins both origins and times
  out after 15 s.
- `/session/jwt` (`external-oauth`) and `/session/service` (`pat`, `keypair-service`) need an `Origin` listed in
  `ALLOWED_ORIGIN` (the Visualforce origin) and answer 409 when the edge runs another auth mode. They mint an encrypted
  edge session. The Origin check keeps other web pages out of a user's browser session; it does not authenticate the caller, so
  in the service modes anyone who can reach the edge can mint a session. Put a service-mode edge behind Cloudflare Access or an
  IP allowlist ([Auth modes](salesforce-install.md#7-auth-modes)).
- `/api/*` needs a valid `X-Edge-Session`; the edge then attaches `SPCS_PAT`. `/api/token` always answers 404.

## How to read this section

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails.
- [2. After install](#2-after-install-errors-in-the-component): the component loads, but sign-in, a chat or an action fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, an optional screenshot, **Cause**, **Fix**, and
**Verify** where a check exists. Most install errors are a wrong value in `apps/salesforce/.env`: fix it and re-run the same
script. After any `set-edge-secrets.sh`, run `deploy-edge.sh`.

> **Redact before you screenshot.** Never capture `SPCS_PAT`, `SALESFORCE_SHARED_SECRET`, `EDGE_SESSION_SECRET`, a JWT, a
> `sid` or frontdoor URL, or a HAR dump. Blur the My Domain, org ID and Snowflake account.

## 1. During install: script and deploy errors

<a id="s1"></a>
### S1. `'sf' on PATH is not the Salesforce CLI`

**Symptom.** A script stops with this message, or `Salesforce CLI not found`.

**Cause.** The Salesforce CLI is not installed, or another tool's `sf` binary comes first on `PATH`.

**Fix.** `npm install -g @salesforce/cli`. List every `sf` with `which -a sf`; if the wrong one wins, run
`export PATH="$(npm prefix -g)/bin:$PATH"` (add it to your shell profile to keep it).

**Verify.** `sf --version` names `@salesforce/cli`.

<a id="s2"></a>
### S2. `set SF_ORG_ALIAS in apps/salesforce/.env`

**Symptom.** `setup-cert.sh`, `deploy-sfdc.sh` or `validate-env.sh --live` stops at once.

**Cause.** `SF_ORG_ALIAS` is empty. There is no default, so a script never deploys to the wrong org.

**Fix.** Set it to the alias you log in with (`sf org list` shows your aliases).

<a id="s3"></a>
### S3. `org '<alias>' is not logged in` or `is not connected`

**Symptom.** A script stops and prints an `sf org login web` command.

**Cause.** The alias was never logged in, or its session expired or was revoked (sandbox refreshes and password resets do this).

**Fix.** Run the printed command yourself; it opens a browser. Use `https://test.salesforce.com` as `SF_LOGIN_URL` for a
sandbox. For a scratch org, create it from the Dev Hub and set `SF_ORG_ALIAS` to the scratch alias. If `sf org login web`
fails with `AuthTimeoutError`, it ran in a shell with no browser handoff (an agent or CI shell): run it in your own terminal
(in Claude Code, type `! sf org login web ...`) and finish the browser login within the timeout.

**Verify.** `sf org display -o "$SF_ORG_ALIAS"` shows `Connected`.

<a id="s4"></a>
### S4. `docker not found` or the Docker API is unreachable

**Symptom.** `deploy-spcs.sh` stops before building.

**Cause.** Docker is not installed or not running. `snow` and `python3` are also required.

**Fix.** Start Docker (`docker info >/dev/null 2>&1 && echo up || echo down`), then re-run. `--no-build` skips only the
build: it still tags and pushes the local `agents-sfdc-app:latest`, so Docker must run either way.

<a id="s5"></a>
### S5. `already exists. Drop --create` or `does not exist. First deploy: deploy-spcs.sh --create`

**Symptom.** `deploy-spcs.sh` refuses to run.

**Cause.** `--create` is only for the first deploy; later deploys roll the existing service onto a new image digest.

**Fix.** Drop or add `--create`. Run `fill-secrets.sh --apply` before the first `--create`.

<a id="s6"></a>
### S6. `service did not reach READY` or the container restarts

**Symptom.** `deploy-spcs.sh` times out waiting for READY, or the status shows restarts.

**Cause.** The server exits at start. Common reasons: a missing or empty secret (`fill-secrets.sh --apply` not run, or run
against another `SECRET_SCHEMA`), `keypair-service` without `SALESFORCE_ALLOW_KEYPAIR`, `local-pat` in a deployed service, or a
shared package missing from the Dockerfile's runner stage (CI builds the image, but a missing `COPY` only fails at start).

**Fix.** Read the container log ([§ 3](#3-diagnostics-not-errors)); the first error names the setting. Fix it, then
`fill-secrets.sh --apply --restart` or re-run `deploy-spcs.sh`.

**Verify.** `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC');` shows `READY`.

<a id="s7"></a>
### S7. `fill-secrets.sh` stops on a value

**Symptom.** One of: `DEFAULT_AGENT_FQN is empty`, `AGENT_ALLOW_LIST must be a JSON array`, `needs SALESFORCE_SHARED_SECRET of
at least 32 characters`, `pat mode needs SNOWFLAKE_PAT`, `SNOWFLAKE_PRIVATE_KEY is encrypted`, or `writing secrets failed`.

**Cause.** The named `.env` value is missing or in the wrong form. `writing secrets failed` means the SQL failed as
ACCOUNTADMIN: usually the bootstrap has not run, or the connection uses another role or account.

**Fix.** Fix the value. Generate a shared secret with `openssl rand -base64 48`. Convert an encrypted key to unencrypted
PKCS#8 with `openssl pkcs8 -topk8 -nocrypt`. For `writing secrets failed`, run `bootstrap-snowflake.sql` first, then re-run.
The dry run (no `--apply`) lists the keys it would set and never prints values.

<a id="s8"></a>
### S8. `certificate SnowflakeAgentsCert not found`

**Symptom.** `setup-cert.sh` stops.

**Cause.** The certificate does not exist in the org, or its API name differs.

**Fix.** In Setup > Certificate and Key Management, create a self-signed certificate with API name `SnowflakeAgentsCert`,
2048-bit, *Exportable Private Key* off. Then re-run `setup-cert.sh`, `set-edge-secrets.sh` and `deploy-edge.sh`. A sandbox
refresh copies certificates, but a new sandbox or scratch org needs its own.

<a id="s9"></a>
### S9. `Worker "agents-embed-salesforce" was not found`

**Symptom.** `set-edge-secrets.sh` or `deploy-edge.sh` stops.

**Cause.** First install, a different `EDGE_WORKER_NAME`, or Wrangler is logged in to another Cloudflare account.

**Fix.** Check `npx wrangler whoami`. For a first install pass `--create` once to both scripts.

<a id="s10"></a>
### S10. `SPCS_VPC_SERVICE_ID is unset or a placeholder`

**Symptom.** `deploy-edge.sh` stops in `hybrid` or `privatelink` mode.

**Cause.** Those modes reach SPCS through a Workers VPC service, and its ID is not in `.env`.

**Fix.** Set `SPCS_VPC_SERVICE_ID` ([private connectivity](salesforce-private-connectivity.md)), or use `NETWORK_MODE=public`.

<a id="s11"></a>
### S11. `deploy-sfdc.sh` stops on a value or a deploy error

**Symptom.** One of: `SALESFORCE_EDGE_URL must be a bare https origin`, `SALESFORCE_JWT_ISSUER must be your My Domain https
URL`, `placeholders remain after rendering`, or an `sf project deploy` component error.

**Cause.** A `.env` value has a path, a trailing slash or `http://`; or the org rejects a component. Common org errors: the
logged-in user lacks *Customize Application* or *Author Apex*, or the org edition has no API access. `LWC1702` on
`snowflakeAgentChat` means the Jest `__tests__` folder was deployed, which happens when `sf project deploy` runs without the
project's `.forceignore`. Deploy through `deploy-sfdc.sh`, which copies it into the temp project.

**Fix.** Fix the value and re-run. For component errors, read the failing component in the `sf` output. The script renders
into a temp copy: never commit rendered metadata.

**Verify.** `validate-env.sh` passes offline.

## 2. After install: errors in the component

<a id="s12"></a>
### S12. `The agent service refused this page (HTTP 403).`

**Symptom.** Sign-in fails with this text. `smoke-test.sh` may also report a CORS mismatch.

**Cause.** The Visualforce origin the page runs on is not in the edge's `ALLOWED_ORIGIN`. Org types use different hosts
(production `--c.vf.force.com`, sandbox `--<sandbox>--c.sandbox.vf.force.com`, Dev Edition `--c.develop.vf.force.com`,
scratch `--c.scratch.vf.force.com`), and a My Domain rename or sandbox refresh changes it.

**Fix.** Open the chat, right-click inside it, *Inspect*, pick the `SnowflakeAgents` frame in the console's context menu and run
`location.origin`. Put that bare https origin in `ALLOWED_ORIGIN`, then `set-edge-secrets.sh` and `deploy-edge.sh`. If Apex
derives the wrong origin for the postMessage pin, set `Visualforce_Origin__c` in the `Snowflake_Agents_Config` record.

**Verify.** `validate-env.sh --live` reports `/session/jwt answers ... with ALLOWED_ORIGIN` (or `/session/service`).

<a id="s13"></a>
### S13. `Snowflake did not accept your Salesforce sign-in (HTTP 401).`

**Symptom.** Sign-in fails with this text in `external-oauth` mode.

![Chat panel: Could not sign in to Snowflake from Salesforce](images/salesforce-error-sign-in.png)

**Cause.** The edge could not verify the Apex-signed JWT. In order of likelihood:

1. The public key changed (a new certificate) and `setup-cert.sh` was not re-run.
2. `SALESFORCE_JWT_ISSUER` is not the My Domain URL (`https://<mydomain>.my.salesforce.com`).
3. `SALESFORCE_JWT_AUDIENCE` differs from the account URL Apex puts in `aud`. Snowflake hostnames use hyphens, so `org_acct`
   becomes `https://org-acct.snowflakecomputing.com`; `deploy-sfdc.sh` normalizes it, but the edge value must match.
4. The JWT expired: the clock is wrong or `Jwt_Ttl_Seconds__c` is very short (Apex clamps it to 60..3600, default 900).

**Fix.** Re-run `setup-cert.sh`, `set-edge-secrets.sh` and `deploy-edge.sh`; correct the issuer or audience in `.env` and push
again. The same text with no status means Apex returned a token the edge never saw: see [S15](#s15).

<a id="s14"></a>
### S14. Chat sends but no answer; `390422` or `network_policy_blocked` in the service log

**Symptom.** Sign-in works, the agent list may load, but a question fails or never answers. The container log shows 390422.

**Cause.** The container calls Snowflake from the compute pool's public NAT, not from Cloudflare. In `external-oauth` it calls as
the mapped user; in `pat` and `keypair-service` as the service identity. That user's network policy does not allow the NAT range.
The range is region-specific; do not copy one from another account.

**Fix.** For a dedicated user (the PAT user `AGENTS_SFDC_SVC`, or a test user you mapped), run
`set-svc-network-policy.sh` (default user `AGENTS_SFDC_SVC`; `--user <NAME>` for another `AGENTS_SFDC_*` user) to preview and
add `--apply` to write it. The preview lists blocked client IPs from `LOGIN_HISTORY` (390422 rows for that user) and the service
log as candidates; add one with `--nat-cidr <cidr>` once you know it is the pool NAT (or all with `--allow-observed`). How to tell
the NAT from noise: [The SPCS egress NAT](../spcs-nat.md#find-the-nat-range). The script never touches account-level policies. Do
not widen a real person's policy: map a dedicated user for testing, or ask the Snowflake admin to add the NAT /24 to the
policy that covers your users.

**Verify.** Ask the question again; the log has no 390422.

<a id="s15"></a>
### S15. `Salesforce could not create a sign-in token: ...`

**Symptom.** Sign-in fails with this text, followed by the Apex message.

**Cause.** Apex ran but failed. The message names the cause:

| Apex message | Fix |
|---|---|
| `Your Salesforce user has no Federation Id.` | Set *Federation ID* on the user to their Snowflake `LOGIN_NAME`. |
| `Could not sign with certificate "SnowflakeAgentsCert"` | Create the certificate ([S8](#s8)) or fix `Oauth_Cert_Dev_Name__c`. |
| `Oauth_Cert_Dev_Name__c, Oauth_Issuer__c and Snowflake_Account_Url__c are required.` | Re-run `deploy-sfdc.sh`. |
| `Snowflake Agents is not configured.` | The config record is missing: re-run `deploy-sfdc.sh`. |
| `Cannot derive the Visualforce origin` | Set `Visualforce_Origin__c` to the page origin ([S12](#s12)). |
| An access error on the controller | Assign the `Snowflake_Agents_User` permission set. |

<a id="s16"></a>
### S16. Auth mode differs between the edge, the container and the org

**Symptom.** One of: `/session/jwt` or `/session/service` answers 409; `validate-env.sh --live` reports `edge is not in
external-oauth mode`, `edge is not in a service mode` or `container auth mode differs`; sign-in works but every call is 401.

**Cause.** `SALESFORCE_AUTH_MODE` was changed in `.env` but not pushed everywhere. The edge reads it from its secrets; the
container from its service spec (a non-create `deploy-spcs.sh` reuses the live spec); the page from the static-resource build
and the `Auth_Mode__c` metadata.

**Fix.** Follow *Switching the auth mode* in [install § 5](salesforce-install.md#5-updates): `fill-secrets.sh --apply`, recreate
the service or `ALTER SERVICE ... FROM SPECIFICATION` with the new mode, `set-edge-secrets.sh` and `deploy-edge.sh`, then
`deploy-sfdc.sh`.

**Verify.** `validate-env.sh --live` passes the session and `container SALESFORCE_AUTH_MODE` checks.

<a id="s17"></a>
### S17. `Salesforce did not answer the sign-in request.`

**Symptom.** Sign-in fails with this text. An action chip or the browser console may show `Not running inside Salesforce.`

**Cause.** The postMessage bridge between the Visualforce page and the LWC failed. Either the page has no trusted `lex` parent
(it was opened directly, or the Lightning host is not a `lightning.force.com`, `my.salesforce.com`, `my.salesforce-setup.com` or
`builder.salesforce-experience.com` origin), or the LWC did not answer within 15 s: it is not on the page, the browser blocked
the frame, or the Apex call was slow. Both cases show the same sign-in text; the raw `Not running inside Salesforce.` appears only
on actions and in the console.

**Fix.** Open the chat from the Lightning record page, not the Visualforce URL. Hard-reload. If it repeats, check the browser
console for a blocked frame ([S19](#s19)) and the Apex debug log for a slow or failing call ([Diagnostics](#3-diagnostics-not-errors)).

<a id="s18"></a>
### S18. `The agent service is unavailable (HTTP 5xx).`

**Symptom.** Sign-in fails with this text, often 500.

**Cause.** The edge is misconfigured (`SPCS_BASE`, `SPCS_PAT` or `EDGE_SESSION_SECRET` missing; or, in `external-oauth`,
`SALESFORCE_JWT_PUBLIC_KEY`, `SALESFORCE_JWT_ISSUER` or `SALESFORCE_JWT_AUDIENCE` missing), or it cannot reach SPCS. A
Cloudflare 1101 or `Edge misconfigured` on `/api/*` is the same cause: an empty or placeholder `SPCS_BASE`. Cloudflare 1016
(origin DNS error) means `SPCS_BASE` names a host that no longer resolves, usually after the service was dropped and recreated
with a new ingress URL.

**Fix.** Run `validate-env.sh --live`; it names the missing Worker secret or the failing hop. For a stale `SPCS_BASE`, run
`deploy-spcs.sh --no-build --update-env` (it writes the current `ingress_url` to `.env`), then `set-edge-secrets.sh` and
`deploy-edge.sh`. A suspended service answers 502 to 504: resume it.

**Verify.** `validate-env.sh --live` reports `edge reaches the container` (`/api/config 200`, or `401 without a user session` in
`external-oauth`).

<a id="s19"></a>
### S19. Blank frame or `refused to connect`

**Symptom.** The component shows an empty box or a browser error in place of the chat.

**Cause.** The browser blocked the page or its calls to the edge. Usually the CSP Trusted Site `Snowflake_Agents_Edge` is
missing or names an old edge URL. Clickjack protection settings can also block the frame. If the frame loads but stays
white with no console violation, the static resource holds the wrong bundle (for example the local harness build).

![Setup: CSP Trusted Sites with Snowflake_Agents_Edge](images/salesforce-setup-csp.png)

**Fix.** Re-run `deploy-sfdc.sh`: it rebuilds the static resource and renders the trusted site from `SALESFORCE_EDGE_URL`. The browser console names the exact
`connect-src` or `frame-ancestors` violation; a `frame-ancestors` one points at the clickjack settings in Setup > Session
Settings.

<a id="s20"></a>
### S20. Old UI or old behavior after a redeploy

**Symptom.** A fix you deployed does not show up.

**Cause.** The browser caches the static resource `snowflake_agents_ui`.

**Fix.** Hard-reload the Lightning page (Cmd+Shift+R or Ctrl+Shift+R). If one user still sees the old UI, clear their site data.

<a id="s21"></a>
### S21. `Your session has expired. Please refresh the page and sign in again.`

**Symptom.** A question fails with this text after sign-in worked.

![Chat panel: Your session has expired](images/salesforce-error-session-expired.png)

**Cause.** A 401 or 403 from `/api/*`. Either the edge session is stale (an `EDGE_SESSION_SECRET` rotation invalidates every
session) or SPCS refused the edge's `SPCS_PAT` (expired, revoked, minted without `ROLE_RESTRICTION = 'AGENTS_SFDC_USER'`, or
`AGENTS_SFDC_USER` lost the service's `ALL_ENDPOINTS_USAGE`, for example after the role was re-created).

**Fix.** Reload the page first. If it repeats for everyone, `validate-env.sh --live` says whether the endpoint grant is missing
(`deploy-spcs.sh --no-build` grants it again). Otherwise run `mint-svc-pat.sh --apply --replace` (it writes the new `SPCS_PAT` to
`.env` without printing it), then `set-edge-secrets.sh` and `deploy-edge.sh`.

**Verify.** `validate-env.sh --live` reports `edge reaches the container` (`/api/config 200`, or 401 without a user session in
`external-oauth`).

<a id="s22"></a>
### S22. `You do not have access to that resource.` or `TOOL_NOT_ACCESSIBLE`

**Symptom.** A chat fails with this text, or the answer carries a tool warning.

**Cause.** The role the call runs as cannot use the agent or one of its tools. In `external-oauth` that is the JWT `scp` role
(`SNOWFLAKE_AGENTS_ROLE`, default `AGENTS_SFDC_USER`), which must be granted to the mapped user.

**Fix.** Grant the role USAGE on the agent and on each tool's semantic view, warehouse, search service or MCP connector. If you
changed `SNOWFLAKE_AGENTS_ROLE`, re-run `deploy-sfdc.sh` so Apex signs the new role.

<a id="s23"></a>
### S23. Agent list is empty or the wrong agent opens

**Symptom.** `No agents found.`, or the chat opens an agent you did not expect.

**Cause.** `DEFAULT_AGENT_FQN` or `AGENT_ALLOW_LIST` is wrong, or the role has no USAGE on the agents. The component's *Agent*
property overrides the org default.

**Fix.** Correct the values, run `fill-secrets.sh --apply --restart`, and check the component property in Lightning App Builder.

<a id="s24"></a>
### S24. Edge secrets drifted from `.env`

**Symptom.** Things worked, then stopped after someone edited `.env`, rotated a value or redeployed from another machine.
`validate-env.sh --live` prints one of `Worker ... has no secret <KEY>`, `edge rejects ALLOWED_ORIGIN`, `edge is not in ...
mode`, `SPCS ingress refused the edge` or `edge cannot reach SPCS`. In `external-oauth` a sessionless `/api/config` 401 with a
JSON `"error"` body is the container answering, so it is reported `ok`; an SPCS refusal carries `"responseType":"ERROR_UNAUTHORIZED"`.

**Cause.** The Worker keeps its own copy of each secret. Editing `.env` changes nothing until the secrets are pushed again, and
`wrangler secret put` against the wrong wrangler env (public vs `privatelink`) writes to a Worker that does not serve traffic.

**Fix.** Run `set-edge-secrets.sh` with the same network flag you deploy with (`--hybrid` and `--privatelink` both write to the
`privatelink` env), then `deploy-edge.sh`. If only the container side drifted (auth mode, agent FQN, allow list), use
`fill-secrets.sh --apply --restart` or the live-spec steps in [Updates](salesforce-install.md#5-updates).

**Verify.** `validate-env.sh --live` has no `FAIL` lines.

<a id="s25"></a>
### S25. `Action "<kind>" is not allowed.`

**Symptom.** The agent proposes an action and the chip shows this text instead of running it.

![Chat panel: Action "updateField" is not allowed](images/salesforce-error-writeback-denied.png)

**Cause.** The effective kinds are the server ceiling ∩ the component's settings, and `<kind>` is not in both. The component
defaults are *Allow actions* off and *Allowed actions* `navigateToRecord,navigateToList,openUrl`, so `updateField` and
`createTask` are denied until a page author opts in.

**Fix.** In Lightning App Builder, select the component, turn on *Allow actions* and add the kind to *Allowed actions*, then
save and activate the page. If the kind is already there, the server ceiling excludes it: check `SALESFORCE_WRITEBACK_KINDS`
(or `SALESFORCE_ADMIN_CEILING`) in the live spec ([Write-back](salesforce-install.md#9-write-back-and-admin-ceiling)).

**Verify.** Ask for the same action; the chip shows `Updated <field>.`, `Created the task.` or `Opened ...`.

<a id="s26"></a>
### S26. `Write-back is disabled by the admin ceiling.`

**Symptom.** Every proposed action shows this text, whatever the component settings.

**Cause.** The container runs with `SALESFORCE_ALLOW_WRITEBACK` unset or `"false"`, or `SALESFORCE_ADMIN_CEILING` sets
`allowWriteback` to anything but `true`. This is the org-wide off switch, so it may be intentional.

**Fix.** If writes should be allowed, set `SALESFORCE_ALLOW_WRITEBACK: "true"` in the live spec and apply it as described in
[Updates](salesforce-install.md#5-updates); a plain `deploy-spcs.sh` reuses the live spec and does not change it.

<a id="s27"></a>
### S27. `Not applied: "<field>" can't be changed here. Editable fields: ...`

**Symptom.** An `updateField` chip shows this text and the record does not change.

**Cause.** *Context fields* is both what the agent sees and the update allowlist. The field is not in it, or field-level
security hides it from the user so it never reached the chat. `Editable fields: none` means *Context fields* is empty.

**Fix.** Add the field's API name (for example `Industry`) to *Context fields* in Lightning App Builder and activate the page.
Grant the user read and edit field-level security on it. The LWC re-checks the list, so an edit made only in the chat cannot
widen it.

<a id="s28"></a>
### S28. `Not applied: there is no current record to update.`

**Symptom.** An `updateField` chip shows this text.

**Cause.** The component is on an app or home page, not a record page, so there is no record to update.

**Fix.** Place the component on a record page, or ask for a non-record action (`createTask` without a related record,
navigation).

<a id="s29"></a>
### S29. An action ran but Salesforce refused the change

**Symptom.** The chip shows a Salesforce message such as `FIELD_CUSTOM_VALIDATION_EXCEPTION`, `INSUFFICIENT_ACCESS`, a
validation rule's text, `Only the current record can be updated.` or `"<field>" is not a field this page exposes.`

**Cause.** DML runs in the LWC through Lightning Data Service as the signed-in user, so sharing, field-level security,
validation rules and required fields apply. The last two messages are the LWC refusing a request that does not match the page.

**Fix.** Treat it as the same edit failing in the standard record UI: grant access, satisfy the validation rule, or ask for a
valid value. Nothing is retried: navigation runs once on the reply, and a write or `openUrl` runs once when you click Confirm.

<a id="s29a"></a>
### S29a. An action waits with Confirm and Cancel instead of running

**Symptom.** An `updateField`, `createTask` or `openUrl` chip shows a prompt such as `Set Industry to “Retail” on this Account
record?` with **Confirm** and **Cancel**, and nothing happens until you click.

**Cause.** By design. Only in-app navigation (`navigateToRecord`, `navigateToList`) runs on its own. Writes and links that leave
Salesforce need a click, so text in a record or a tool result cannot make the agent change data or open a site by itself.

**Fix.** Read the prompt and click **Confirm** if it is what you asked for; **Cancel** changes nothing. There is no setting to
auto-run writes.

<a id="s30"></a>
### S30. `Only https links can be opened.` or `openUrl needs a valid https URL.`

**Symptom.** An `openUrl` chip shows one of these texts.

**Cause.** Only `https:` URLs without embedded credentials are opened, and both the frame and the LWC check it.

**Fix.** None needed for a non-https link; that is the policy. If the agent should link elsewhere, change the agent's
instructions to produce https URLs.

<a id="s31"></a>
### S31. The agent does not know the record's fields

**Symptom.** Answers ignore the record on the page, or the agent asks which record you mean.

**Cause.** *Context fields* is empty (the default sends none), lists API names that do not exist on the object, or the user
lacks field-level security on them. (`SALESFORCE_ALLOW_RECORD_CONTEXT` is published in `/api/config` but the component does
not read it yet, so it is not the cause.)

**Fix.** Set *Context fields* to comma-separated API names on that object (for example `Name,Industry,AnnualRevenue`) and check
field-level security.

<a id="s32"></a>
### S32. Users cannot see the component, or it shows an Apex access error

**Symptom.** The component is missing from the record page, or it renders an error such as `You do not have access to the Apex
class named 'SnowflakeAgentsController'`.

**Cause.** The user lacks the *Snowflake Agents User* permission set (Apex classes and the Visualforce page), or the Lightning
page with the component is not activated for their app, record type or profile.

**Fix.** Assign the permission set (`sf org assign permset -o "$SF_ORG_ALIAS" -n Snowflake_Agents_User -b <username>`, or Setup
> Permission Sets) and activate the page in Lightning App Builder for the right app and profile. `deploy-sfdc.sh` assigns the
permission set only to the deploying user.

<a id="s33"></a>
### S33. The first message in an e2e or docs-capture run fails, the rest work

**Symptom.** In a fresh Playwright run, the first chat times out or errors; later ones answer.

**Cause.** The service was just resumed or rolled and is still warming up, or the NAT range was not yet in the service user's
network policy ([S14](#s14)).

**Fix.** Wait for `SYSTEM$GET_SERVICE_STATUS` to show `READY`, run `smoke-test.sh`, then re-run the spec. If the container log
shows 390422, fix the network policy first.

## 3. Diagnostics (not errors)

Start with the two read-only scripts, then go to the log of the hop that failed.

| Tool | What it tells you |
|---|---|
| `apps/salesforce/scripts/validate-env.sh` | Offline `.env` check: required keys per auth mode, bare https origins, `SF_ORG_ALIAS`, `.env` permissions |
| `validate-env.sh --live` | Adds the sf login, the Worker's secret names (`wrangler secret list`), and edge probes that name the drifted value ([S24](#s24)) |
| `apps/salesforce/scripts/smoke-test.sh` | Post-deploy: edge `/healthz` 200, `/api/*` 401 without a session, session-mint gating, CORS for the Visualforce origin, hardening probes and, with `CONN`/`SERVICE` and `snow`, service `READY` |

**Sign-in status in DevTools.** Open the browser's Network tab on the Lightning page and find the `session/jwt` (or
`session/service`) request to the edge:

| Status | Meaning | Entry |
|---|---|---|
| 200 | Session minted; any later failure is on `/api/*` | [S21](#s21), [S22](#s22) |
| 400 | Bad request body (expected for `validate-env.sh`'s empty probe) | – |
| 401 | Token rejected (`Invalid token` or `Token expiring`) | [S13](#s13) |
| 403 | `Forbidden origin` | [S12](#s12) |
| 409 | Wrong auth mode for this route | [S16](#s16) |
| 500 | Edge misconfigured | [S18](#s18) |
| No request | The bridge never got a token | [S15](#s15), [S17](#s17) |

**Logs.** Never paste a token, PAT, private key or `sid`/frontdoor URL into a ticket; redact them first.

- Container:
  `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC', 0, 'agents-sfdc-app', 100);`
  and `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC');`.
- Worker: `npx wrangler tail agents-embed-salesforce` from `packages/salesforce-edge` (add `--env privatelink` for hybrid and
  privatelink installs).
- Node edge: the process log (`docker logs <container>` for the edge image).
- Apex: Setup > Debug Logs, add a trace flag for the user, reproduce, and open the `SnowflakeAgentsController` log.
- Blocked logins: `SELECT event_timestamp, client_ip, error_code, error_message FROM
  TABLE(SNOWFLAKE.INFORMATION_SCHEMA.LOGIN_HISTORY(RESULT_LIMIT => 1000)) WHERE user_name = 'AGENTS_SFDC_SVC' ORDER BY 1 DESC;`
  (use the mapped user's name for `external-oauth`).

**Snowflake error codes in the logs.**

| Code | Meaning | Entry |
|---|---|---|
| 390422 | Network policy blocked the client IP | [S14](#s14) |
| 390303 | Invalid OAuth access token (key, issuer, audience or user mapping) | [S13](#s13) |
| 390318 | OAuth access token expired | [S13](#s13) |

**Expected output that is not an error.**

- `wrangler` warns `Multiple environments are defined ... but no target environment was specified` on public deploys. The
  public Worker is the top-level env, so this is expected.
- The scripts run on the macOS system bash 3.2; you do not need a newer bash. Run them with `bash <script>`, not `sh`.
- `sf org assign permset` reports `Duplicate PermissionSetAssignment` on a re-run; the assignment already exists.
- `smoke-test.sh` skips the `READY` check when `CONN`/`SERVICE` or `snow` are not available.

**Quick fixes.**

| Change | Run |
|---|---|
| Any edge value in `.env` | `set-edge-secrets.sh` (same network flag), then `deploy-edge.sh` |
| Agent FQN, allow list, container PAT or key | `fill-secrets.sh --apply --restart` |
| Code or image | `deploy-spcs.sh` |
| Edge URL, issuer, audience, role, auth mode or SPA | `deploy-sfdc.sh`, then hard-reload |
| Write-back ceiling or other spec env | Live-spec steps in [Updates](salesforce-install.md#5-updates) |
| Certificate | The rotation in [Operations](salesforce-install.md#11-operations): `setup-cert.sh`, the integration key, `set-edge-secrets.sh`, `deploy-edge.sh` |

For hybrid and privatelink installs, see the `SFPL` entries in
[salesforce-private-connectivity.md](salesforce-private-connectivity.md) and the shared
[private connectivity guide](../private-connectivity.md).
