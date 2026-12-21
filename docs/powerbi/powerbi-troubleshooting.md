# Power BI troubleshooting

Failures you can hit while installing or using Snowflake Agents for Power BI (Unofficial). Install steps are in
[powerbi-install.md](powerbi-install.md).

> **Not tested or supported:** embedded (app-owns-data) reports and Power BI mobile. Problems there are out of scope; reproduce
> in the Power BI Service or Desktop first.

Every visual error starts with *Could not connect:* or shows a red chat banner with **Copy request ID**. Paste that ID when you
search the container log ([§ 3](#3-diagnostics-not-errors)).

## How the edge gates requests

- The visual runs in a sandboxed iframe, so requests carry `Origin: null`. The edge allows CORS for `null` and the header `X-Edge-Session`.
- `/api/*` needs a valid `X-Edge-Session` (an encrypted JWE minted by `/token/exchange` or the gateway `/session/*` routes); the edge
  then attaches `SPCS_PAT`. `/api/token` always answers 404.
- Gateway routes (`/session/start`, `/session/poll`) answer 404 unless `POWERBI_GATEWAY=1`, and are rate limited per IP.

## How to read this section

- [1. During install](#1-during-install-script-and-deploy-errors): a script, deploy or SQL step fails before the visual loads.
- [2. After install](#2-after-install-errors-in-the-visual): the visual loads, but sign-in, the agent list or a chat fails.
- [3. Diagnostics](#3-diagnostics-not-errors): how to see the real error when the cause is not obvious.

Every entry has the same shape: a heading with the error text, then **Symptom**, an optional screenshot, **Cause**, **Fix**, and
**Verify** where a check exists. Fix in order, and re-run the same script: most install errors are a wrong value in
`apps/powerbi/.env`. After any `set-edge-secrets.sh`, run `deploy-edge.sh`.

> **Redact before you screenshot.** Never capture tokens, PATs, secrets, device codes or HAR dumps. Blur tenant, workspace and account identifiers.

## 1. During install: script and deploy errors

### P1. Docker daemon not running

**Symptom.** `push-dev-image.sh` or `deploy-spcs.sh` cannot connect to the Docker API.

**Cause.** Docker is not running.

**Fix.** Start Docker, check `docker info >/dev/null 2>&1 && echo up || echo down`, then re-run.

### P2. Image push fails

**Symptom.** `push-dev-image.sh` cannot push to the repository.

**Cause.** Wrong repository URL.

**Fix.** Use `repository_url` from `SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_POWERBI_DB.PUBLIC` (no scheme).

### P3. PAT rejected

**Symptom.** Ingress calls fail authentication.

**Cause.** You captured `token_name` instead of `token_secret`, the PAT lacks `ROLE_RESTRICTION = 'AGENTS_POWERBI_USER'`, or the
service user's network policy blocks the caller.

**Fix.** Re-mint with `bash apps/powerbi/scripts/mint-svc-pat.sh --apply --replace` (role restriction set, `token_secret` written to
`.env` as `SPCS_PAT`, never printed), then `set-edge-secrets.sh` and `deploy-edge.sh`. Check the policy with
`set-svc-network-policy.sh` ([P25](#p25-your-snowflake-accounts-network-policy-is-blocking-this-connection)).

### P4. Server refuses to start

**Symptom.** The container exits at start with an auth-mode error.

**Cause.** `local-pat` / `pat` is refused when `NODE_ENV=production` or the bind is not loopback, unless `ALLOW_INSECURE_AUTH_MODE=1`.

**Fix.** For the shared-secret install set `ALLOW_INSECURE_AUTH_MODE=1`; otherwise use an Entra-based mode.

### P5. Service not READY

**Symptom.** The visual gets 502/503 or no answer while the edge probes in `smoke-test.sh` pass (the smoke test does not check the service).

**Cause.** Image, spec or secrets problem.

**Fix.** Check READY with `snow sql -c <conn> -q "SELECT SYSTEM\$GET_SERVICE_STATUS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI')"`, then `SYSTEM$GET_SERVICE_LOGS`
([§ 3](#reading-the-spcs-container-log)). `AGENTS_POWERBI_SVC` is the service *user*, not the service.

### P6. Container fails at start, CI green

**Symptom.** Local or SPCS container dies on boot while CI passes.

**Cause.** The Dockerfile is missing a `COPY` of a shared package's `src/` and `package.json`.

**Fix.** Add the `COPY` and rebuild. `scripts/check-docker-copy.py` catches this in CI.

### P7. Worker missing

**Symptom.** `set-edge-secrets.sh` or `deploy-edge.sh` dies with "Worker missing".

**Cause.** The Worker `agents-embed-powerbi` does not exist yet.

**Fix.** Pass `--create` once.

### P8. `deploy-edge.sh --privatelink` refuses

**Symptom.** The script refuses to deploy.

**Cause.** `service_id` is still `REPLACE_WITH_VPC_SERVICE_ID` in `packages/powerbi-edge/wrangler.jsonc`.

**Fix.** Set `SPCS_VPC_SERVICE_ID` and the wrangler value, then re-run.

## 2. After install: errors in the visual

### P10. `/api/*` 500 `Edge misconfigured` or Cloudflare 1101

**Symptom.** Every `/api/*` call returns 500 or Cloudflare error 1101.

**Cause.** `SPCS_BASE` is empty or a placeholder, or secrets landed on a different Worker.

**Fix.** `bash apps/powerbi/scripts/deploy-spcs.sh --no-build --update-env` writes the current ingress to `.env` as `SPCS_BASE`.
Keep the Worker name `agents-embed-powerbi`, then run `set-edge-secrets.sh` and `deploy-edge.sh`.

**Verify.** `npx wrangler secret list --name agents-embed-powerbi` (names only), run from `packages/powerbi-edge`.

### P11. Visual shows a blocked-request error

**Symptom.** Requests from the visual are blocked by the browser.

**Cause.** The edge host is not in the `.pbiviz` `WebAccess` privilege (built for a different edge URL).

**Fix.** Set `POWERBI_EDGE_URL`, rebuild with `package-visual.sh` and re-upload.

### P12. CORS failure

**Symptom.** Browser console shows a CORS error on `/api/*`.

**Cause.** The preflight does not allow `Origin: null` and header `X-Edge-Session`.

**Fix.** Redeploy the edge and run `smoke-test.sh`.

### P13. `acquireAADTokenService` fails or returns no token

**Symptom.** Entra SSO sign-in fails in an uploaded visual.

**Cause.** Expected: the AAD auth API does not work for private org-store visuals (only AppSource or debug mode). The tenant switch
may also be off.

**Fix.** Use `gateway` (or `shared-secret`). For debug-mode SSO, enable *Allow user to use AAD authentication in Power BI visuals*.

### P14. 401 from `/token/exchange` (`entra-sso`)

**Symptom.** Token exchange returns 401.

**Cause.** The token `azp` is not in `ENTRA_ALLOWED_CLIENT_IDS`, `ENTRA_AUDIENCE_URI` is wrong, or the scope is not `<visual_guid>_CV_ForPBI`.

**Fix.** Align the three values with the Entra app registration.

### P15. Gateway: `Gateway sign-in is not enabled on this edge.`

**Symptom.** The visual reads *Could not connect: Gateway sign-in is not enabled on this edge.* and never shows a device code.

![Power BI visual: Could not connect: Gateway sign-in is not enabled on this edge.](images/powerbi-error-gateway-disabled.png)

**Cause.** `/session/start` answered 404: `POWERBI_GATEWAY=1` is not set on the edge, or the edge was deployed before it was set.
If the visual instead asks for Entra SSO, it was packaged without `POWERBI_VISUAL_AUTH_MODE=gateway`.

**Fix.** Set `POWERBI_GATEWAY=1`, run `set-edge-secrets.sh` then `deploy-edge.sh`. For the second case, rebuild and re-upload the visual.

**Verify.** `curl -s -o /dev/null -w '%{http_code}\n' -X POST "$POWERBI_EDGE_URL/session/start"` is not 404.

### P16. Gateway: Microsoft page does not open

**Symptom.** The code appears but the sign-in page never opens.

**Cause.** The tenant blocks `host.launchUrl`, or the viewer chose **Cancel** in Power BI's *Confirm Navigation* dialog
([P32](#p32-confirm-navigation-dialog-when-the-report-opens)).

**Fix.** Enter the code at the Microsoft device-login page manually; the visual keeps polling until the code expires. Or use `shared-secret`.

### P17. 401 on `/api/*` in shared-secret mode

**Symptom.** Every call is 401.

**Cause.** `POWERBI_SHARED_SECRET` differs between the edge and the packaged visual, or is under 32 characters.

**Fix.** Rebuild the visual after the secret is final, redeploy the edge and re-upload.

### P18. Old behavior after re-upload

**Symptom.** The visual still behaves like the previous build.

**Cause.** The org-store visual was not refreshed in the report.

**Fix.** Remove and re-add the visual in the report.

### P19. History lost on reload

**Symptom.** Chat history disappears when the report reloads.

**Cause.** Expected: the sandbox has no `localStorage`.

**Fix.** None.

### P20. 302 from SPCS ingress

**Symptom.** `/api/*` fails and the edge log shows a 302 from the SPCS ingress to a Snowflake login page. Happens on the Worker
and the Node edge.

**Cause.** The ingress did not accept the credential: the edge sent `Bearer` instead of `Snowflake Token="<PAT>"` (an old edge
build), `SPCS_PAT` is expired or revoked, or the PAT's role has no usage on the service endpoint.

**Fix.** Redeploy a current edge. Re-mint the PAT with `ROLE_RESTRICTION` and push it with `set-edge-secrets.sh`. Check the
endpoint grant ([P26](#p26-you-do-not-have-access-to-that-resource)).

### P21. Wrong client IP or rate limits (Node edge)

**Symptom.** Everyone shares one rate limit, or the IP looks wrong.

**Cause.** `TRUSTED_PROXY_HOPS` does not match the proxy chain.

**Fix.** Set it to the number of trusted proxies in front of the edge.

### P22. Gateway: `Sign-in was declined, expired or your account has no access.`

**Symptom.** After the code is entered, the visual reads *Could not connect: Sign-in was declined, expired or your account has
no access.* with **Try again**.

![Power BI visual: Could not connect: Sign-in was declined, expired or your account has no access.](images/powerbi-error-signin-declined.png)

**Cause.** `/session/poll` answered 403: the viewer cancelled at Microsoft, the code expired (15 minutes), Conditional Access
blocked the app, or the viewer's `upn` maps to no Snowflake `login_name`.

**Fix.** Choose **Try again** and finish within the code's lifetime. If it repeats, check that the viewer has a Snowflake user
whose `LOGIN_NAME` equals their Entra `upn`, and that admin consent was granted for the gateway app.

### P23. Entra SSO: `Sign-in was rejected. Your account may not be mapped to a Snowflake user.`

**Symptom.** `entra-sso` (debug or AppSource) builds read *Could not connect: Sign-in was rejected. Your account may not be
mapped to a Snowflake user.*

**Cause.** `/token/exchange` answered 401 or 403. Either the Entra token was rejected ([P14](#p14-401-from-tokenexchange-entra-sso))
or the OBO token for Snowflake was refused because no user has the viewer's `upn` as `LOGIN_NAME`.

**Fix.** Fix P14 first, then create or map the Snowflake user.

### P24. Gateway: `Sign-in failed (502).` after approving the code

**Symptom.** The Microsoft page says the sign-in worked, but the visual reads *Could not connect: Sign-in failed (502).*

![Power BI visual: Could not connect: Sign-in failed (502).](images/powerbi-error-signin-failed.png)

**Cause.** The edge could not redeem the device code. The usual reason is `AADSTS7000218` (*the request body must contain
client_assertion or client_secret*): `GATEWAY_CLIENT_ID` is unset and falls back to `OBO_CLIENT_ID`, a confidential app.

**Fix.** Register a dedicated public-client app (*Allow public client flows* = Yes, no secret, Snowflake scope consented), set
`GATEWAY_CLIENT_ID` to it, then `set-edge-secrets.sh` and `deploy-edge.sh`. See
[Gateway (device-code sign-in)](powerbi-install.md#gateway-device-code-sign-in).

**Verify.** `npx wrangler tail agents-embed-powerbi` during a sign-in shows no `AADSTS` error.

### P25. `Your Snowflake account's network policy is blocking this connection.`

**Symptom.** Sign-in works, but the first question shows a red banner: *Your Snowflake account's network policy is blocking
this connection. Contact your Snowflake administrator.* The server logged `network_policy_blocked` (Snowflake **390422**).

![Power BI visual: Your Snowflake account's network policy is blocking this connection.](images/powerbi-error-network-policy.png)

**Cause.** The container calls Cortex from the compute pool's public NAT, and the service user's network policy only allows the
edge. The NAT range is region-specific; do not copy one from another account.

**Fix.** Find the pool's NAT `/24` from the failed logins and the service log ([Find the NAT range](../spcs-nat.md#find-the-nat-range)),
then add it to `AGENTS_POWERBI_INGRESS_POLICY` on `AGENTS_POWERBI_SVC`. Never edit the account policy, and never allowlist a
private `10.x`.

```bash
bash apps/powerbi/scripts/set-svc-network-policy.sh --nat-cidr <observed-prefix>/24           # dry run: prints the SQL
bash apps/powerbi/scripts/set-svc-network-policy.sh --nat-cidr <observed-prefix>/24 --apply
```

The script keeps the Cloudflare ranges and any NAT ranges already on the policy, and prints blocked IPs from `LOGIN_HISTORY` and
the service log as candidates (added only with `--allow-observed`). A user that already carries another user-level policy is
left alone unless `--replace`. See [Checking which policy blocked a call](#checking-which-policy-blocked-a-call).

**Verify.** Ask again; the answer streams.

### P26. `You do not have access to that resource.`

**Symptom.** A red banner reads *You do not have access to that resource.* The log shows `agent_forbidden` or Snowflake
*403 Insufficient privileges to operate on agent*.

![Power BI visual: You do not have access to that resource.](images/powerbi-error-agent-forbidden.png)

**Cause.** The role behind the call (`AGENTS_POWERBI_USER` for the service, or the viewer's default role with a user token) lacks
`USAGE` on the agent, its database and schema, or the tools' objects and warehouse.

**Fix.** Grant the agent path. In zsh, single-quote SQL that contains `!` or the shell expands it:

```bash
snow sql -q 'GRANT USAGE ON DATABASE SUPERSTORE TO ROLE AGENTS_POWERBI_USER;
GRANT USAGE ON SCHEMA SUPERSTORE.AGENTS TO ROLE AGENTS_POWERBI_USER;
GRANT USAGE ON AGENT SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT TO ROLE AGENTS_POWERBI_USER;
GRANT SERVICE ROLE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_POWERBI_USER;'
```

The last grant covers the ingress endpoint; without it the edge gets a 302 or 403 before the agent is reached.

### P27. Agent list is empty

**Symptom.** The agent picker has nothing to choose, or only the default agent.

**Cause.** With `AGENTS_POWERBI_DB.CONFIG.AGENT_ALLOW_LIST` empty, the list comes from `SHOW AGENTS` as the calling role, so a
role with no `USAGE` on any agent sees nothing ([P26](#p26-you-do-not-have-access-to-that-resource)). A non-empty allow list is
a fixed set (only those agents), and malformed JSON is ignored silently.

**Fix.** Grant the role usage on the agents, or set the secret to a JSON array such as
`[{"fqn":"SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT","displayName":"Superstore 360"}]`. Restart the service
(`deploy-spcs.sh --no-build`) so it rereads the secret.

### P28. The agent never filters the report

**Symptom.** Answers stream, but no write-back status line or filter appears, even with write-back on in the Format pane.

**Cause.** The server ceiling is off. `apps/powerbi/service_spec.yml` ships with `POWERBI_ALLOW_WRITEBACK: "false"`, and authors
can only narrow the ceiling. An action kind missing from `POWERBI_WRITEBACK_KINDS` is also dropped.

**Fix.** Set `POWERBI_ALLOW_WRITEBACK: "true"` (and the kinds you allow), then `deploy-spcs.sh --update`. See
[§ 7](powerbi-install.md#7-write-back-and-admin-ceiling).

A filter the visual applied does not show in the report's slicers (they still read *All*), so check the cards and charts
instead. Power BI keeps it for the viewer between sessions, and *Reset to default* does not clear it: ask the agent to clear
the filters (a `clearFilter` action).

### P29. Visual is blank after upload

**Symptom.** The visual frame stays empty in Desktop and the Service, with no error text.

**Cause.** The bundle did not register the visual class where Power BI looks for it (`window[<guid>].default`). Builds that
skip `scripts/package-pbiviz.mjs`, or older packagers, produce this.

**Fix.** Rebuild with `package-visual.sh` from a current checkout, re-upload, then remove and re-add the visual ([P18](#p18-old-behavior-after-re-upload)).

### P30. Visual stays on `Connecting…`

**Symptom.** The visual shows *Connecting…* and never shows a device code or error.

**Cause.** Older builds covered the gateway prompt with the connecting state. On current builds, the start request is hanging:
the edge is unreachable from the viewer's network or the host is missing from `WebAccess` ([P11](#p11-visual-shows-a-blocked-request-error)).

**Fix.** Rebuild and re-upload. Then check the browser network tab for `/session/start`.

### P31. Visual looks cramped when docked narrow

**Symptom.** In a narrow column, the composer and messages overlap or use the wide layout.

**Cause.** Older builds sized the layout from the report window, not the visual's own width.

**Fix.** Rebuild and re-upload. Give the visual at least about 320 px of width.

### P32. `Confirm Navigation` dialog when the report opens

**Symptom.** Opening the report shows Power BI's *Confirm Navigation* dialog for a Microsoft URL.

**Cause.** Expected in gateway mode: the visual asks Power BI to open the device-login page (`launchUrl`), and Power BI confirms
any external navigation.

**Fix.** **Continue** opens the page. **Cancel** is fine too; open the device-login page by hand and enter the code shown in the visual.

### P33. `This visual is no longer available` or `Can't display this visual`

**Symptom.** A published report shows a placeholder instead of the agent visual.

**Cause.** The report uses a private visual (imported from a file), which the Service does not load from a published definition,
or the report's `visualType` does not match the org-store id (`<guid>_OrgStore`).

**Fix.** Upload the `.pbiviz` as an organizational visual ([install § 4](powerbi-install.md#4-package-and-upload-to-the-org-store))
and add it from *My organization*. For the sample, match `visualType` to your GUID.

### P34. 401 on `/api/*` with no sign-in prompt

**Symptom.** Calls fail with 401 and the visual does not ask the viewer to sign in again.

**Cause.** The edge session expired or was minted with a different `EDGE_SESSION_SECRET` (rotated since). The sandbox has no
`localStorage`, so every report reload needs a fresh session.

**Fix.** Reload the report to restart sign-in. If it repeats right after sign-in, the edge has two different secrets (for
example a Worker and a Node edge): run `set-edge-secrets.sh` and redeploy both.

## 3. Diagnostics (not errors)

### Reading the SPCS container log

```bash
snow sql --role SYSADMIN -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI',0,'agents-powerbi',400)"
```

Search the output for the request ID from the visual's **Copy request ID** button.

### Checking which policy blocked a call

A 390422 or `network_policy_blocked` names no policy. Snowflake applies the most specific one: the user's policy, else the
security integration's (OAuth tokens), else the account's.

```sql
SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER AGENTS_POWERBI_SVC;
SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN ACCOUNT;
DESCRIBE NETWORK POLICY <policy>;
```

Compare `client_ip` in `LOGIN_HISTORY` with the policy's ranges. Fix the user's policy with `set-svc-network-policy.sh`
([P25](#p25-your-snowflake-accounts-network-policy-is-blocking-this-connection), [SPCS NAT](../spcs-nat.md)); never loosen the account policy.

### Quick fixes

| Need | Run |
|---|---|
| Re-apply edge secrets | `bash apps/powerbi/scripts/set-edge-secrets.sh` then `bash apps/powerbi/scripts/deploy-edge.sh --public` |
| Check `.env` | `bash apps/powerbi/scripts/validate-env.sh [--live]` (`--live` also checks grants and the service user's policy) |
| Service user policy | `bash apps/powerbi/scripts/set-svc-network-policy.sh [--nat-cidr <cidr>] [--apply]` |
| Tear down | `bash apps/powerbi/scripts/teardown.sh` (plan), then `down --yes` ([install § 10](powerbi-install.md#10-tear-down)) |
| Post-deploy probe | `bash apps/powerbi/scripts/smoke-test.sh` (5 edge probes; no service check) |

More probes for Cortex Code operators: [`skills/powerbi-deploy/references/failures.md`](../../skills/powerbi-deploy/references/failures.md).
