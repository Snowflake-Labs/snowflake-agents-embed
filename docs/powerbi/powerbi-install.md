# Power BI install guide

Snowflake Agents for Power BI (Unofficial) is a custom visual (`.pbiviz`) that bundles the chat UI and talks to an edge (Cloudflare
Worker or self-hosted Node) in front of an SPCS service. Complete the [master install guide](../install-guide.md) first (Snowflake
account, Cortex agent). There is no Native App and no Streamlit wizard; configuration is `apps/powerbi/.env` (copy
`apps/powerbi/.env.example`). See also [authentication-patterns.md](../authentication-patterns.md).

Cortex Code operators: [`skills/powerbi-deploy`](../../skills/powerbi-deploy/SKILL.md) and
[`skills/powerbi-deploy-edge-node`](../../skills/powerbi-deploy-edge-node/SKILL.md) (self-hosted Node edge). Scripts under
`apps/powerbi/scripts/` are invoked with `bash`.

Other Power BI docs:

- [powerbi-troubleshooting.md](powerbi-troubleshooting.md): symptom-driven fixes.
- [Superstore 360 sample report](../../examples/superstore-360/powerbi/README.md): a one-page report with the visual docked.

> **Validation status.** The render-time exception is caught and shown as an inline error panel instead of being hidden by Power BI.
> **Verified in the Power BI Service** (2026-11-26, the [docs capture](#appendix-b-e2e-and-docs-capture)): org-store upload,
> field binding, gateway sign-in, a streamed answer and live write-back (a Region filter plus a Discount change) on the
> [sample report](#sample-report). The capture stack had the server ceiling raised; the shipped `service_spec.yml` keeps it off.
> **Not tested or supported:** embedded (app-owns-data) reports and Power BI mobile. Supported targets are the Power BI Service and Desktop. See [Platform constraints](#2-platform-constraints).

> **Entra SSO does not work for private org-store visuals.** `host.acquireAADTokenService` works only for AppSource-approved visuals
> or visuals in debug mode. `entra-sso` is the packaging default and the recommended mode wherever it works. Org-store deployments
> need [`gateway`](#gateway-device-code-sign-in), an opt-in that gives per-user identity without a secret in the bundle but exposes
> a public device-code endpoint; read its [Risk](#gateway-device-code-sign-in) note first.

## Contents

1. [Extra prerequisites](#1-extra-prerequisites)
2. [Platform constraints](#2-platform-constraints)
3. [Install (Path A, SPCS and edge)](#3-install-path-a-spcs-and-edge)
4. [Package and upload to the org store](#4-package-and-upload-to-the-org-store)
5. [Auth modes](#5-auth-modes): [Entra SSO](#entra-sso-debug-or-appsource-visuals), [Gateway](#gateway-device-code-sign-in), [Shared-secret fallback](#shared-secret-fallback)
6. [Network modes](#6-network-modes)
7. [Write-back and admin ceiling](#7-write-back-and-admin-ceiling)
8. [Verify](#8-verify)
9. [Operations](#9-operations)
10. [Tear down](#10-tear-down)

- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e and docs capture](#appendix-b-e2e-and-docs-capture)

## 1. Extra prerequisites

On top of the [master install guide](../install-guide.md) prerequisites:

| Tool / access | Notes |
|---|---|
| Power BI admin | Needed to upload the visual to the org store and to change tenant settings. |
| Entra admin | App registrations and admin consent (gateway or Entra SSO). |
| `snow` CLI | ACCOUNTADMIN for bootstrap, SYSADMIN for the service. |
| Docker | Builds and pushes the `linux/amd64` image. Must be running before `push-dev-image.sh` / `deploy-spcs.sh`. |
| Cloudflare account and `wrangler` | Hosts the edge Worker `agents-embed-powerbi`. Self-hosted: [`powerbi-deploy-edge-node`](../../skills/powerbi-deploy-edge-node/SKILL.md). |
| Node 22+ | Builds the visual and runs the packager. |
| A Cortex agent | `AGENTS_POWERBI_USER` needs `USAGE` on the agent, its database and schema. |

Do not run Teams or Tableau scripts for a Power BI install: it has its own database (`AGENTS_POWERBI_DB`), pool, service user and Worker.

## 2. Platform constraints

- **Opaque origin.** The visual runs in a sandboxed iframe, so requests carry `Origin: null`. The edge answers CORS for `null`;
  `/api/*` is gated by the `X-Edge-Session` header, not by origin.
- **No storage.** The sandbox has no `localStorage` or `sessionStorage`. Chat history and settings use an in-memory store and are lost on reload.
- **WebAccess privilege.** The visual may only call hosts listed in its `WebAccess` privilege. `package-visual.sh` stamps your edge URL
  into it, so the `.pbiviz` is built per edge URL.
- **Size.** The `.pbiviz` bundles chat-core and is about 1.5 MiB.
- **Network.** The viewer's browser calls the edge directly; the edge must be reachable from users' networks (public Worker, or an internal Node edge).
- **Embedded (app-owns-data): not tested, not supported.** The Playwright specs in `apps/powerbi/e2e` embed a report with
  `powerbi-client` and are skipped by default (`E2E_RUN_EMBED=1` runs them). In the one tenant we tried, Power BI loaded the bundle
  but never created the visual in an embedded report, and a trivial private visual behaved the same, so the cause is the tenant or
  report setup, not this visual. Use the visual in the Power BI Service and Desktop.
- **Mobile: not tested, not supported.** `openUrl` is refused on mobile by design and `launchUrl` popups are unavailable.
- **Org store only in the Service.** A private visual imported into a report (*Import a visual from a file*) works in Desktop, but
  the Service does not load it from a published report definition. Upload it as an organizational visual ([§ 4](#4-package-and-upload-to-the-org-store)).

## 3. Install (Path A, SPCS and edge)

Run from the repo root. All scripts read only `apps/powerbi/.env`, fail loudly, and never modify an existing resource without a flag.

1. `bash apps/powerbi/scripts/validate-env.sh [--live]` (read-only). `--live` also checks the snow connection's account, that
   role `AGENTS_POWERBI_USER` has USAGE on `DEFAULT_AGENT_FQN` and no secret grants, and that `AGENTS_POWERBI_SVC` has a
   user-level network policy. A missing `SPCS_BASE` is only a warning: step 4 writes it.
2. Bootstrap Snowflake as ACCOUNTADMIN: run `apps/powerbi/scripts/bootstrap-dev-spcs.sql` (database `AGENTS_POWERBI_DB`, pool
   `AGENTS_POWERBI_POOL`, EAI `AGENTS_POWERBI_EAI`, image repo, role `AGENTS_POWERBI_USER` and service user `AGENTS_POWERBI_SVC`).
   Then `fill-dev-secrets.sh`, which writes the `CONFIG` secrets from `.env` and applies them (the temp SQL file is removed).
3. Service PAT: `mint-svc-pat.sh` prints the plan; `mint-svc-pat.sh --apply` mints `AGENTS_POWERBI_INGRESS_PAT` on
   `AGENTS_POWERBI_SVC` with `ROLE_RESTRICTION = 'AGENTS_POWERBI_USER'` and writes it to `.env` as `SPCS_PAT` without printing
   it. It refuses when `SPCS_PAT` is already set or the token exists, unless `--replace`.
4. Service: `deploy-spcs.sh --create` validates, builds and pushes the image, renders `apps/powerbi/service_spec.yml` for
   `POWERBI_AUTH_MODE`, creates the service as SYSADMIN, grants its endpoint role to `AGENTS_POWERBI_USER` and
   `AGENTS_POWERBI_SVC`, waits for READY and writes the ingress to `.env` as `SPCS_BASE`. An older `SPCS_BASE` (from a dropped
   service) is replaced. Roll later versions with `deploy-spcs.sh [--no-build]
   [--update] [--update-env]` (rolls the existing service onto the new image digest; `--update` re-renders the spec). It does
   not run the smoke test.
5. Network policy: `set-svc-network-policy.sh [--nat-cidr <pool NAT /24>]` prints the policy; add `--apply` to create
   `AGENTS_POWERBI_INGRESS_POLICY` (Cloudflare ranges plus each `--nat-cidr`) and attach it to `AGENTS_POWERBI_SVC`. Without it
   the edge or the Cortex hop fails with `390422`. To find the NAT range see [Find the NAT range](../spcs-nat.md#find-the-nat-range). A Node edge uses
   `--nat-only` with a `--nat-cidr` for its own egress.
6. Edge: `set-edge-secrets.sh --create` (generates `EDGE_SESSION_SECRET` if absent and writes it to `.env`), then
   `deploy-edge.sh --public`. The Worker is `agents-embed-powerbi`. After any secret change, run `deploy-edge.sh` again.
7. Package and upload: see [§ 4](#4-package-and-upload-to-the-org-store).
8. `smoke-test.sh` (read-only): see [§ 8](#8-verify).
9. Sample report (optional): see [Sample report](#sample-report).

**Self-hosted Node edge.** See the [`powerbi-deploy-edge-node`](../../skills/powerbi-deploy-edge-node/SKILL.md) skill. Build
`apps/powerbi/edge.Dockerfile`; set `PUBLIC_ORIGIN` and `TRUSTED_PROXY_HOPS`.

### Sample report

[`examples/superstore-360/powerbi`](../../examples/superstore-360/powerbi/README.md) is a one-page Superstore 360 report (cards,
Region and Discount slicers, two charts) with the agent visual docked on the right and bound to Region, Category, Segment and
the sales measures. The data is inlined in the model, so only the visual talks to Snowflake.

![Superstore 360 Overview with the agent visual](images/powerbi-sample-overview.png)

1. Build the data and agent, after this install so `AGENTS_POWERBI_USER` exists (re-run the grants step if it was skipped):

   ```bash
   cd examples/superstore-360 && ./run-all.sh -c <conn>
   ```

2. Upload the visual to the org store ([§ 4](#4-package-and-upload-to-the-org-store)). The report references it as
   `SnowflakeAgentsPbi3C91D7_OrgStore`; if you build with another GUID, change it in the report's `visual.json`.
3. With `PBI_TENANT_ID`, `PBI_CLIENT_ID`, `PBI_CLIENT_SECRET` and `PBI_WORKSPACE_ID` in `apps/powerbi/.env`, publish and grant
   viewers (the service principal needs *Service principals can use Fabric APIs* and Member or Admin on the workspace):

   ```bash
   node examples/superstore-360/powerbi/publish-report.mjs --grant viewer@contoso.com:Viewer
   ```

4. Open the printed URL, sign in ([gateway](#gateway-device-code-sign-in)) and pick `SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`.

The visual opts in to write-back; the server ceiling ([§ 7](#7-write-back-and-admin-ceiling)) still decides which actions run.

![The agent filtering the report to South and setting Discount to 20%, with write-back allowed (2x speed)](images/powerbi-writeback.gif)

## 4. Package and upload to the org store

1. Set `POWERBI_EDGE_URL` to the Worker origin, then `bash apps/powerbi/scripts/package-visual.sh` to produce
   `packages/powerbi/dist/snowflakeAgents.pbiviz`.
2. Power BI admin portal > *Organizational visuals* > *Add visual* > upload `snowflakeAgents.pbiviz`; enable it for the organization
   (or specific groups).
3. Authors find it under *Get more visuals > My organization*. Re-upload on every edge URL or secret change: in
   *Organizational visuals*, open the visual's *Actions* menu > *Settings*, choose the new `.pbiviz` and click *Update*
   (there is no separate Update menu item). Viewers may need a hard refresh before the new build loads.

![Admin portal, Organizational visuals, Add visual from a file](images/powerbi-admin-upload.png)

4. In a report in Editing mode, add the visual and drag fields to **Fields** and what-if columns to **Parameters (what-if columns)** in the Build
   pane. Only bound fields and the page's filter state are sent to the agent, and only with summary data allowed.

![Edit mode, the agent visual selected, fields bound in the Build pane](images/powerbi-bind-fields.png)

## 5. Auth modes

**Recommended: `entra-sso`** (the packaging default, with full token validation at the edge). Private org-store visuals cannot use it,
so they need `gateway`, which you opt in to with `POWERBI_VISUAL_AUTH_MODE=gateway` and `POWERBI_GATEWAY=1`; read its
[Risk](#gateway-device-code-sign-in) note. `shared-secret` is an explicit opt-in for trusted tenants only.

| Visual mode | Server `POWERBI_AUTH_MODE` | Identity | Secret in `.pbiviz` | Where it works |
|---|---|---|---|---|
| `entra-sso` (default, recommended) | `entra-sso` | Per-user (Entra `upn` to `login_name`) | None | Debug mode, AppSource only |
| `gateway` (opt-in; org store) | `entra-sso` (set `POWERBI_VISUAL_AUTH_MODE=gateway`, `POWERBI_GATEWAY=1` on the edge) | Per-user (device-code sign-in) | None | Service, Desktop (needs `launchUrl`) |
| embedded `tokenProvider` | any | Whatever the embedding app mints | None | App-owns-data hosts (untested) |
| `shared-secret` | `pat` / `local-pat` | One service identity | Yes | Org store; needs `ALLOW_POWERBI_SHARED_SECRET_BUILD=1` |

`package-visual.sh` maps server `pat` / `local-pat` to `shared-secret`, and `POWERBI_VISUAL_AUTH_MODE=gateway` to `gateway`. The
embedded `tokenProvider` is a seam in `packages/powerbi/src/config.ts` (`setConfig({ tokenProvider })`) for a host that wraps the
bundle; the browser still only ever holds an encrypted edge session.

### Entra SSO (debug or AppSource visuals)

1. Entra app registration (the "resource" app): set the Application ID URI to `POWERBI_AAD_RESOURCE_URI` (for example
   `api://<edge-host>/<app-id>`). Expose a scope named `<visual_guid>_CV_ForPBI` (the GUID from `pbiviz.json`).
2. Add the Power BI client IDs as preauthorized clients on that scope, and list them in `ENTRA_ALLOWED_CLIENT_IDS` on the edge (the token's `azp` is checked).
3. Create a second app (or reuse one) for the on-behalf-of exchange: `OBO_CLIENT_ID` / `OBO_CLIENT_SECRET`, with `SNOWFLAKE_SCOPE`
   delegated permission. Configure Snowflake External OAuth so the Entra `upn` claim maps only to `login_name`.
4. Fabric admin portal tenant settings: enable *Allow user to use AAD authentication in Power BI visuals* and *Add and use
   certified/organizational visuals*; for e2e tests, *Service principals can use Fabric APIs*.
5. Set `POWERBI_AUTH_MODE=entra-sso`, `ENTRA_AUDIENCE_URI`, `ENTRA_REQUIRED_SCOPE` and `AZURE_TENANT_ID` in `.env`.

Per-user network policies must stay restricted.

### Gateway (device-code sign-in)

The visual asks the edge to start an Entra device-code flow (`/session/start`), shows the code, opens the Microsoft page with
`host.launchUrl`, and polls `/session/poll`. The edge exchanges the code for a Snowflake-scoped token, seals it in an encrypted
gateway session (its own issuer and key salt) and returns only that session. The Snowflake token never reaches the browser. The
session is refreshed by asking the user to sign in again when it nears expiry.

![Power BI visual: Sign in: enter code ABCD1234 at https://login.microsoft.com/device. Waiting for you to finish…](images/powerbi-gateway-signin.png)

Power BI asks the viewer to confirm the navigation (*Confirm Navigation*) before `launchUrl` opens the Microsoft page. Choosing
**Cancel** is fine: open the device page by hand and enter the code. The visual keeps polling until the code expires.

1. Entra app registration: a **dedicated** public-client app. Authentication, *Allow public client flows* = Yes, no client
   secret. API permissions: the Snowflake scope (`SNOWFLAKE_SCOPE`), `openid`, `profile`. Grant admin consent. Do not reuse the
   OBO app: `GATEWAY_CLIENT_ID` falls back to `OBO_CLIENT_ID`, and a confidential app fails redemption with `AADSTS7000218`,
   which the visual shows as *Sign-in failed (502)* ([P24](powerbi-troubleshooting.md#p24-gateway-sign-in-failed-502-after-approving-the-code)).
2. Snowflake External OAuth security integration: map the Entra `upn` claim only to `login_name`. List the app's audience in
   `EXTERNAL_OAUTH_AUDIENCE_LIST`. Per-user network policies must stay restricted.
3. Edge secrets: `POWERBI_GATEWAY=1`, `GATEWAY_CLIENT_ID`, `AZURE_TENANT_ID`, `SNOWFLAKE_SCOPE`, `EDGE_SESSION_SECRET`; then
   `set-edge-secrets.sh` and `deploy-edge.sh`. The routes return 404 unless `POWERBI_GATEWAY=1` and are rate limited per IP.
4. Package: `POWERBI_VISUAL_AUTH_MODE=gateway bash apps/powerbi/scripts/package-visual.sh`. Check there is no secret:
   `unzip -p dist/snowflakeAgents.pbiviz resources/*.pbiviz.json | grep -c POWERBI_SHARED_SECRET` should print 0.

**Risk: device-code phishing.** With `POWERBI_GATEWAY=1` anyone on the internet can call `/session/start` and get a real device code
for your tenant's Snowflake scope; nothing ties it to a Power BI report. An attacker can send that code to a tenant user ("enter
ABCD1234 at microsoft.com/devicelogin to open the report"), poll `/session/poll`, and receive a working edge session as that user
once they approve. The edge rate limits `/session/start` (10 per minute per client IP) and `/session/poll` per IP, which slows
abuse but does not prevent it. To reduce the risk:

- Tell users to enter only a code the visual itself displayed, and to check that the Microsoft page names the gateway app.
- Restrict the gateway app with Entra Conditional Access: limit the device-code flow (authentication flows policy) to compliant
  or managed devices or named locations, and to the users or groups who need the visual.
- Restrict who can reach the edge where you can (an IP allowlist for your users' egress ranges, or an internal Node edge).
- Review Entra sign-in logs for the gateway app (device-code sign-ins) and keep per-user Snowflake network policies restricted.

Some tenants block `launchUrl`; then open the device page by hand, or use `shared-secret`.

### Shared-secret fallback

Build with `ALLOW_POWERBI_SHARED_SECRET_BUILD=1` (the packager refuses otherwise). Set `POWERBI_AUTH_MODE=pat` (server),
`POWERBI_SHARED_SECRET` (at least 32 chars, edge only) and `ALLOW_INSECURE_AUTH_MODE=1`. Trade-offs:

- **No per-user identity.** Every viewer acts as the service user; Snowflake governance is per service role, not per person.
- **The secret is embedded in the `.pbiviz`**, so anyone who can open the file or the report can extract it. That makes the edge
  equivalent to a public endpoint for the service role: whoever has the secret can call it from anywhere, and the edge cannot use
  `Origin` to tell the visual apart (it is `null`). Put the edge behind an IP allowlist (your users' egress ranges) or keep it
  internal, grant the service role only what every viewer may see, and rotate the secret whenever the visual leaves the tenant.
- Use it with the **service PAT only**, minted with `ROLE_RESTRICTION`, and keep the service user's **network policy restricted**.
- `package-visual.sh` warns on every shared-secret build. Rotate by changing `POWERBI_SHARED_SECRET`, re-running
  `set-edge-secrets.sh` and `deploy-edge.sh`, and re-uploading a rebuilt visual.

## 6. Network modes

`NETWORK_MODE` in `apps/powerbi/.env` is `public` (default), `hybrid` or `privatelink`. Only `public` has been run for Power BI;
`hybrid` and `privatelink` are untested. The viewer's browser still calls the edge directly in every mode, so the edge must stay
reachable from users' networks. Setup and the `deploy-edge.sh --privatelink` steps: [powerbi-private-connectivity.md](powerbi-private-connectivity.md),
with the shared steps in [private-connectivity.md](../private-connectivity.md).

## 7. Write-back and admin ceiling

Write-back (filters, cross-highlight, what-if, URLs) is off by default. Server-side ceiling: `POWERBI_ADMIN_CEILING` (JSON) or
`POWERBI_ALLOW_SUMMARY_DATA`, `POWERBI_MAX_SUMMARY_ROWS`, `POWERBI_ALLOW_WRITEBACK`, `POWERBI_WRITEBACK_KINDS`. Authors can only
narrow it in the format pane.

`apps/powerbi/service_spec.yml` ships with `POWERBI_ALLOW_WRITEBACK: "false"`; change it and run `deploy-spcs.sh --update` to
raise the ceiling.

In the Format pane, **Agent** picks the default agent, **Context sent to agent** sets what is sent (summary data, row cap) and
**Agent actions** sets which actions the agent may take, within the ceiling.

![Format pane with the Agent, Context sent to agent and Agent actions cards](images/powerbi-format-pane.png)

Filters, cross-highlights and parameter changes run once, as soon as the answer arrives; the visual shows a status line for
each. Only `openUrl` waits for the viewer to click Confirm. The visual keeps every filter it applied in its single filter slot,
so a later Discount change does not drop an earlier Region filter. A filter from the visual does not show in the report's
slicers, which still read *All*; clear it by asking the agent to clear the filters (*Reset to default* does not).

![Power BI report filtered to South with Discount at 20%, after the agent's actions](images/powerbi-writeback-applied.png)

## 8. Verify

`bash apps/powerbi/scripts/smoke-test.sh` checks `/healthz` (200 on the Node edge, 404 on the Worker), unauthenticated `/api/agents`
401/403, bad-token `/token/exchange` 400/401, `/api/token` 404 and the `Origin: null` preflight. It does not check the service; run
`snow sql -c <conn> -q "SELECT SYSTEM\$GET_SERVICE_STATUS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI')"` for READY. Then open the visual in a report in
the Power BI Service or Desktop: a healthy install shows the agent picker, a composer and a streamed answer. If it is blank or shows
an error panel, go to [powerbi-troubleshooting.md](powerbi-troubleshooting.md).

![Power BI visual: streamed answer for total sales and profit by region, with the verified query](images/powerbi-chat-answer.png)

## 9. Operations

- New server build: `deploy-spcs.sh [--no-build]` (rolls onto the new image digest). A recreated service has a new ingress:
  `deploy-spcs.sh --no-build --update-env` writes it to `SPCS_BASE`, then run `set-edge-secrets.sh` and `deploy-edge.sh`.
- Edge secrets changed: `set-edge-secrets.sh` then `deploy-edge.sh` (a `secret put` alone leaves warm isolates).
- Edge URL or secret changed: rebuild the `.pbiviz` and re-upload it; remove and re-add the visual in reports that still show old behavior.
- Container log: `snow sql --role SYSADMIN -q "SELECT SYSTEM\$GET_SERVICE_LOGS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI',0,'agents-powerbi',400)"`.

## 10. Tear down

`apps/powerbi/scripts/teardown.sh` removes the Path A install, or use the [powerbi-teardown](../../skills/powerbi-teardown/SKILL.md)
skill. It reads only `apps/powerbi/.env`, checks that the snow connection is `SNOWFLAKE_ACCOUNT` before any DROP and touches only
`AGENTS_POWERBI_*` objects and the Worker `agents-embed-powerbi`.

1. Power BI admin portal > *Organizational visuals*: delete the visual, or keep it for the next install. Reports that use it
   then show an error. A self-hosted Node edge is stopped and removed by hand.
2. Review the plan (read-only; lists each object as exists or missing):

   ```bash
   bash apps/powerbi/scripts/teardown.sh
   ```

3. Remove it:

   ```bash
   bash apps/powerbi/scripts/teardown.sh down --yes [--keep-worker] [--drop-ingress-policy]
   bash apps/powerbi/scripts/teardown.sh plan --verify   # exit 1 if anything is left
   ```

   In order: the Worker (unless `--keep-worker`), the service (as SYSADMIN), the network policy `AGENTS_POWERBI_INGRESS_POLICY`
   (only with `--drop-ingress-policy`: it is first unset from the `AGENTS_POWERBI_*` users that carry it; a user outside that
   prefix is reported and left, and the drop then fails), the EAI, the pool, `AGENTS_POWERBI_SVC` (with its PATs), the role
   `AGENTS_POWERBI_USER` and `AGENTS_POWERBI_DB` (image repo, secrets, network rule). Before the role is dropped its grants are
   saved to `apps/powerbi/.teardown/AGENTS_POWERBI_USER.sql` (gitignored), the same as:

   ```bash
   bash scripts/role-grants.sh save --host powerbi --exclude-db AGENTS_POWERBI_DB
   ```

   After the re-install (§ 3), replay the agent, data and user grants with `bash scripts/role-grants.sh replay --host powerbi`.
4. Left in place: the Cortex agents, any External OAuth security integration, the Entra apps, the account network policy and
   the other hosts' objects. Drop an integration you created only for Power BI by hand.

## Appendix A. Security model

- **Sandbox.** The visual runs in a sandboxed iframe (`Origin: null`) and may only call hosts in its `WebAccess` privilege.
  The edge cannot rely on origin, so `/api/*` is gated by `X-Edge-Session`; `/api/token` always answers 404.
- **Credential custody.** The browser holds only an encrypted edge session (JWE, key from `EDGE_SESSION_SECRET` via HKDF). It
  never holds the service PAT or a Snowflake or Entra token. The edge attaches `SPCS_PAT`, minted with `ROLE_RESTRICTION`.
- **Gateway.** The edge runs the device-code flow and redeems the code itself, so the Snowflake-scoped token stays at the edge,
  sealed in a gateway session with its own issuer and key salt. The routes are off unless `POWERBI_GATEWAY=1` and are rate
  limited per IP. They are public: anyone can start a flow and redeem it once a tenant user enters the code, so device-code
  phishing is a real risk, not a theoretical one. Prefer `entra-sso` where it works; with `gateway`, restrict the app with
  Conditional Access ([Risk](#gateway-device-code-sign-in)).
- **Identity.** External OAuth maps the Entra `upn` claim only to `login_name`. Per-user network policies must stay restricted.
- **Shared secret.** `shared-secret` stamps a secret into the `.pbiviz`; anyone with the file can call the edge as the service
  user from anywhere, so treat the edge as public for the service role and put an IP allowlist in front of it. The packager
  refuses unless `ALLOW_POWERBI_SHARED_SECRET_BUILD=1`; use it only in trusted tenants.
- **Write-back** is default-deny: the allowed kinds are the server ceiling intersected with the author's Format pane settings.
- **Insecure modes.** `local-pat` / `pat` refuse `NODE_ENV=production` or a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`.

## Appendix B. e2e and docs capture

`apps/powerbi/e2e` holds the Playwright specs; see its [README](../../apps/powerbi/e2e/README.md). The `harness` project runs on
every PR with nothing live (`npm run e2e:powerbi:pr`, which builds `packages/powerbi/dist-harness` first). The other projects need
the live-only packages and a tenant. Install them and the browser once:

```bash
npm install --prefix apps/powerbi/e2e
npx playwright install chromium
```

| Config / project | What it covers |
|---|---|
| `playwright.config.ts`, `harness` | The production visual bundle in a sandboxed iframe (Origin `null`) with a fake visual host and a mocked edge: chat, each auth mode's error copy, write-back (auto-run once, never from history, `openUrl` Confirm and https only, ceiling ∩ author settings) |
| `playwright.config.ts`, `mocked` | Embedded report with the edge intercepted. Skipped unless `E2E_RUN_EMBED=1` (embedded is unsupported) |
| `playwright.config.ts`, `live` | Same, against a real agent (`@live`) |
| `playwright.capture.config.ts`, `capture` | The screenshots and GIF in these docs, in the real Service as the Entra test user |

```bash
# Docs capture (needs ENTRA_TEST_* in apps/powerbi/.env.test, the gateway org visual and the sample report)
npx playwright test -c apps/powerbi/e2e/playwright.capture.config.ts --project=capture
bash scripts/docs/video-to-gif.sh apps/powerbi/e2e/.state/live.webm docs/powerbi/images/powerbi-writeback.gif \
  --start <gifStart> --end <gifEnd> --crop 1532:827:68:48
```

The device-code page is never screenshotted, and the code is replaced with `ABCD1234`. Shots are clipped below the Service top
bar. Review every image for tenant, workspace and user names before committing.
