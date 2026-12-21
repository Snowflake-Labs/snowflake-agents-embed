# Salesforce install guide

Snowflake Agents for Salesforce is an LWC (`snowflakeAgentChat`) that frames a Visualforce page (`SnowflakeAgents`). The page loads
the chat SPA from the static resource `snowflake_agents_ui` and talks to an edge (Cloudflare Worker or self-hosted Node) in front of
an SPCS service. Complete the [master install guide](../install-guide.md) first (Snowflake account, Cortex agent). There is no
Native App and no Streamlit wizard; configuration is `apps/salesforce/.env` (copy `apps/salesforce/.env.example`). See also
[authentication-patterns.md](../authentication-patterns.md).

Cortex Code operators: [`skills/salesforce-deploy`](../../skills/salesforce-deploy/SKILL.md),
[`skills/salesforce-deploy-edge-node`](../../skills/salesforce-deploy-edge-node/SKILL.md) (self-hosted Node edge) and
[`skills/salesforce-teardown`](../../skills/salesforce-teardown/SKILL.md). Scripts under `apps/salesforce/scripts/` are invoked
with `bash`.

Other Salesforce docs:

- [salesforce-troubleshooting.md](salesforce-troubleshooting.md): symptom-driven fixes, by ID (`S1`..).
- [salesforce-private-connectivity.md](salesforce-private-connectivity.md): `hybrid` and `privatelink` network modes.
- [`apps/salesforce/config/project-scratch-def.json`](../../apps/salesforce/config/project-scratch-def.json): a scratch org definition for trying the install.

> **Validation status.** Unit tests, LWC jest, Apex tests (85%+ coverage) and the Worker dry-run bundle pass in CI. The live
> deploy, the Playwright live specs and the screenshots in these docs were run against a Developer Edition org. Production,
> sandbox, Trailblaze and scratch orgs use the same scripts; only the values in the
> [per-environment checklist](#6-per-environment-checklist) change.
> **Not tested or supported:** Experience Cloud sites, the Salesforce mobile app and Salesforce Classic. The component targets
> Lightning Experience record, app and home pages. See [Platform constraints](#2-platform-constraints).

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
13. [Migrating from CoWork](#13-migrating-from-cowork)

- [Appendix A. Security model](#appendix-a-security-model)
- [Appendix B. e2e and docs capture](#appendix-b-e2e-and-docs-capture)
- [Appendix C. Environment reference](#appendix-c-environment-reference)

## 1. Prerequisites

On top of the [master install guide](../install-guide.md) prerequisites:

| Tool / access | Notes |
|---|---|
| Salesforce org with My Domain deployed | Production, Developer Edition, sandbox, Trailblaze or scratch. Try a sandbox or scratch org first. |
| System Administrator (or equivalent) | Creates a certificate, deploys metadata (Apex, LWC, Visualforce, custom metadata, CSP Trusted Site), assigns permission sets and edits users' Federation ID. |
| Salesforce CLI (`sf`) | `npm install -g @salesforce/cli`. Check it with `sf --version`: the output must name `@salesforce/cli`. Other tools (Symfony, some internal CLIs) also install an `sf` binary that can shadow it; `which -a sf` lists every one on `PATH`. If the wrong one comes first, run `export PATH="$(npm prefix -g)/bin:$PATH"`. The scripts stop with the same hint ([S1](salesforce-troubleshooting.md#s1)). |
| `snow` CLI | A connection with ACCOUNTADMIN (bootstrap, secrets, network policy, integration) and SYSADMIN (the service). |
| Docker | Builds and pushes the `linux/amd64` server image (buildx on Apple silicon). Must be running before `deploy-spcs.sh`. |
| Cloudflare account and `wrangler` | `npx wrangler login` once. Hosts the edge Worker `agents-embed-salesforce`. Self-hosted instead: [`salesforce-deploy-edge-node`](../../skills/salesforce-deploy-edge-node/SKILL.md). |
| Node 22+ | Builds the static resource and runs `wrangler`. |
| A Cortex agent | `AGENTS_SFDC_USER` needs `USAGE` on the agent, its database and schema, and on its tools (semantic views, warehouse, MCP connectors). |

No Connected App or External Client App is needed: Apex signs the user's JWT with an org certificate, and Snowflake trusts it
through an External OAuth integration.

Do not run Teams, Tableau or Power BI scripts for a Salesforce install: it has its own database (`AGENTS_SFDC_APP_DB`), pool
(`AGENTS_SFDC_APP_POOL`), service user (`AGENTS_SFDC_SVC`) and Worker.

## 2. Platform constraints

- **The chat runs in a Visualforce iframe.** Lightning Web Security (and Locker) would block the SPA's network and DOM use inside
  the LWC, so the LWC frames the Visualforce page `SnowflakeAgents`. The page is served from the org's Visualforce domain, which is
  a different origin from the Lightning page.
- **The two sides talk over `postMessage`.** The LWC pins the frame's origin and the page pins the Lightning origin. Messages are
  `init` (record context, user name, locale), `getJwt` (Apex mints the user's JWT) and `action` (write-back). Each request times
  out after 15 s. Nothing is posted with `'*'`.
- **The edge allowlist is the Visualforce origin.** `ALLOWED_ORIGIN` must be the exact origin the frame runs on, not the
  Lightning or My Domain URL. The format depends on the org type:

  | Org type | Visualforce origin |
  |---|---|
  | Production, Developer Edition | `https://<mydomain>--c.vf.force.com` |
  | Sandbox | `https://<mydomain>--<sandbox>--c.sandbox.vf.force.com` (the My Domain name already includes `--<sandbox>`) |
  | Trailblaze (Trailhead playground) | `https://<mydomain>--c.trailblaze.vf.force.com` |
  | Scratch | `https://<mydomain>--c.scratch.vf.force.com` |

  `SnowflakeAgentsConfig.visualforceOrigin` derives the same value from the My Domain URL. Orgs with enhanced domains turned
  off, or with a custom Visualforce domain, need `Visualforce_Origin__c` set in the custom metadata record.
- **Read the real origin rather than guessing it.** Open the Lightning page, open DevTools, select the `SnowflakeAgents` frame in
  the console's context menu and run `location.origin`. A mismatch shows up as a 403 at sign-in ([S12](salesforce-troubleshooting.md#s12)).
- **Static resources are cached.** After a redeploy, users need a hard reload of the Lightning page ([S20](salesforce-troubleshooting.md#s20)).

## 3. How it fits together

- The LWC (Lightning page) embeds a Visualforce page in an iframe. The page loads `agents.js` and `agents.css` from the static
  resource and calls the edge directly with an `X-Edge-Session` header.
- The LWC and the page talk over the origin-pinned `postMessage` bridge described above. Neither side accepts messages from any
  other origin.
- Record context (only the fields the page author lists in *Context fields*, filtered by field-level security) and the user's
  name and locale arrive through `init`.
- The edge serves no pages. It mints sessions at `/session/jwt` and `/session/service`, proxies `/api/*` to SPCS and attaches the
  service PAT.
- Apex classes `SnowflakeAgentsController`, `SnowflakeAgentsJwt` and `SnowflakeAgentsConfig` serve the LWC; the settings live in
  the custom metadata record `Snowflake_Agents_Config.Default`. It holds no secret.

```
Lightning page ──LWC snowflakeAgentChat──postMessage──▶ Visualforce SnowflakeAgents (static resource SPA)
     │ Apex: SnowflakeAgentsJwt signs JWT                       │ X-Edge-Session
     ▼                                                          ▼
 cert SnowflakeAgentsCert                         edge (Worker / Node) ──SPCS_PAT──▶ SPCS AGENTS_SFDC ──▶ Cortex
                                                                                 (user's Snowflake token)
```

## 4. Install (Path A)

Run from the repo root. Every script reads only `apps/salesforce/.env`, fails loudly, and never modifies an existing resource
without a flag. Start with:

```bash
cp apps/salesforce/.env.example apps/salesforce/.env && chmod 600 apps/salesforce/.env
# fill the required keys (the file explains each), then:
bash apps/salesforce/scripts/validate-env.sh
```

Keep comments in `.env` on their own line: the scripts read everything after `=` as the value. Every `snow` call uses `-c <conn>`
when you pass it, else `SNOWFLAKE_CONNECTION` from `.env`, else your default connection; set `SNOWFLAKE_CONNECTION` once and the
`-c` below is optional.

1. **Bootstrap Snowflake.** Run `apps/salesforce/scripts/bootstrap-snowflake.sql` as ACCOUNTADMIN
   (`snow sql -c <conn> -f apps/salesforce/scripts/bootstrap-snowflake.sql`). It is idempotent and creates the database
   `AGENTS_SFDC_APP_DB` (schemas `PUBLIC` and `CONFIG`), `PUBLIC.IMAGE_REPO`, the pool `AGENTS_SFDC_APP_POOL`, the egress rule
   `PUBLIC.SF_EGRESS` and integration `AGENTS_SFDC_EAI`, the six `CONFIG` secrets, the role `AGENTS_SFDC_USER` and the service
   user `AGENTS_SFDC_SVC`, and grants SYSADMIN what it needs to own the service.

2. **Mint the edge PAT** for the service user:

   ```bash
   bash apps/salesforce/scripts/mint-svc-pat.sh -c <conn>            # plan: prints the SQL
   bash apps/salesforce/scripts/mint-svc-pat.sh -c <conn> --apply
   ```

   It adds the token `AGENTS_SFDC_EDGE` to `AGENTS_SFDC_SVC` with `ROLE_RESTRICTION = 'AGENTS_SFDC_USER'` (90 days; `--days N`)
   and writes it to `SPCS_PAT` in `.env` without echoing it. It refuses when `SPCS_PAT` is already set or the token exists, unless
   `--replace`. Snowflake refuses a PAT for a user without a network policy, so do step 3 before you use it.

3. **Restrict the service user's network policy.**

   ```bash
   bash apps/salesforce/scripts/set-svc-network-policy.sh -c <conn>          # dry run: prints the policy
   bash apps/salesforce/scripts/set-svc-network-policy.sh -c <conn> --apply
   ```

   The policy `AGENTS_SFDC_INGRESS_POLICY` goes on `AGENTS_SFDC_SVC` (never on `SNOWFLAKE_USER`). It allows Cloudflare's published
   ranges plus the SPCS NAT /24 the container calls Snowflake from. On a first install the NAT range is unknown: apply, run step 5,
   and if the first chat fails with 390422 re-run the script. It prints each IP `LOGIN_HISTORY` and the service log show as blocked
   as a candidate /24 but does not add it: check it is the pool NAT, then pass `--nat-cidr <a.b.c.0/24>` (or `--allow-observed`).
   A re-run keeps CIDRs already on the policy. Account-level policies are never touched. How to find the NAT:
   [The SPCS egress NAT](../spcs-nat.md#find-the-nat-range).

4. **Fill the container secrets.**

   ```bash
   bash apps/salesforce/scripts/fill-secrets.sh -c <conn>          # dry run: lists keys as set or empty, never values
   bash apps/salesforce/scripts/fill-secrets.sh -c <conn> --apply
   ```

   It writes `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST`, `ALLOWED_ORIGINS` (from `ALLOWED_ORIGIN`), `SALESFORCE_SHARED_SECRET` and
   `SNOWFLAKE_PAT` (and `SNOWFLAKE_PRIVATE_KEY` for `keypair-service`) to `AGENTS_SFDC_APP_DB.CONFIG` as ACCOUNTADMIN, through a
   mode-600 temp file that is removed on exit. In `external-oauth` leave `SNOWFLAKE_PAT` empty.

5. **Create the service.**

   ```bash
   bash apps/salesforce/scripts/deploy-spcs.sh --create -c <conn>
   ```

   It builds and pushes the image, renders `apps/salesforce/service_spec.yml` from `.env` (account, auth mode, secret schema) and
   runs `CREATE SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC` as SYSADMIN, then waits for `READY`. It refuses an existing
   service; later deploys drop `--create` and pin the image digest. Every run grants
   `SERVICE ROLE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC!ALL_ENDPOINTS_USAGE` to `AGENTS_SFDC_USER` (the PAT's role; without it the
   ingress refuses the edge). `SPCS_BASE` may be empty here: the script waits for the ingress URL and writes it to `.env`. An
   older `SPCS_BASE` (from a dropped service) is replaced. The closing
   smoke test is skipped until the edge exists (step 6); `SKIP_SMOKE=1` skips it always.

6. **Deploy the edge.**

   ```bash
   bash apps/salesforce/scripts/set-edge-secrets.sh --create
   bash apps/salesforce/scripts/deploy-edge.sh --create
   ```

   `set-edge-secrets.sh` generates `EDGE_SESSION_SECRET` if it is empty and pushes the edge secrets without echoing them. Put the
   Worker's https origin in `SALESFORCE_EDGE_URL`. For `hybrid` or `privatelink` pass the flag to both scripts (see
   [Network modes](#8-network-modes)). Self-hosted Node edge: [`salesforce-deploy-edge-node`](../../skills/salesforce-deploy-edge-node/SKILL.md).

7. **Log in to the org** once, with the alias you put in `SF_ORG_ALIAS`:

   ```bash
   sf org login web --instance-url https://login.salesforce.com -a <alias>    # production, Developer Edition, Trailblaze
   sf org login web --instance-url https://test.salesforce.com -a <alias>     # sandbox
   sf org create scratch -f apps/salesforce/config/project-scratch-def.json -a <alias> -v <dev-hub-alias>   # scratch
   ```

   A My Domain URL also works as `--instance-url`. Set `SF_LOGIN_URL` to the same URL. The login opens a browser; run it in your
   own terminal (in Cortex Code, prefix it with `!`). Check it with `sf org display -o <alias>`.

8. **`external-oauth` only: create the signing certificate and the Snowflake integration.**
   1. In Setup, search **Certificate and Key Management** and click **Create Self-Signed Certificate**.
   2. Label `SnowflakeAgentsCert`, Unique Name `SnowflakeAgentsCert`, Key Size 2048, **Exportable Private Key** unchecked,
      **Use Platform Encryption** unchecked. Save. The Metadata API cannot create a key pair, so this step is manual.
   3. Run `bash apps/salesforce/scripts/setup-cert.sh`. It reads the certificate from the org and writes
      `SALESFORCE_JWT_PUBLIC_KEY` to `.env`; `--print` prints the public key for the integration instead.
   4. Create the integration from the commented template at the end of `bootstrap-snowflake.sql`, as ACCOUNTADMIN:

      ```sql
      CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SFDC_EXTOAUTH
        TYPE = EXTERNAL_OAUTH  ENABLED = TRUE  EXTERNAL_OAUTH_TYPE = CUSTOM
        EXTERNAL_OAUTH_ISSUER = 'https://<mydomain>.my.salesforce.com'          -- = SALESFORCE_JWT_ISSUER
        EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '<setup-cert.sh --print, no PEM header>'
        EXTERNAL_OAUTH_AUDIENCE_LIST = ('https://<org>-<account>.snowflakecomputing.com')  -- = SALESFORCE_JWT_AUDIENCE
        EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
        EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
        EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
        EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';
      ```

      The audience is the hyphenated account URL, not the locator URL. Re-run `set-edge-secrets.sh` and `deploy-edge.sh` so the
      edge has the new public key.

9. **Deploy the org metadata.**

   ```bash
   bash apps/salesforce/scripts/deploy-sfdc.sh --dry-run   # render and validate only
   bash apps/salesforce/scripts/deploy-sfdc.sh
   ```

   It renders the metadata from `.env` into a temp copy of `force-app` (the tracked placeholders stay untouched), builds the
   static resource, deploys to `SF_ORG_ALIAS` with `RunLocalTests`, and assigns `Snowflake_Agents_User` to the deploying user.
   On a re-deploy the message "Duplicate PermissionSetAssignment" is harmless. `--no-build` reuses the last static resource;
   `--no-tests` skips the Apex tests (sandbox and scratch only: production deploys need them). It also deploys the CSP Trusted
   Site for the edge (Setup > Security > Trusted URLs):

   ![Setup, Trusted URLs, with the Snowflake_Agents_Edge entry active for the edge origin](images/salesforce-setup-csp.png)

10. **Give users access and place the component.**
    - Assign the permission set **Snowflake Agents User** (Setup > Users > Permission Sets), or
      `sf org assign permset -n Snowflake_Agents_User -o <alias> -b <username>`.
    - `external-oauth`: set each user's **Federation ID** (Setup > Users > Edit) to their Snowflake `LOGIN_NAME`. It becomes the
      JWT `sub`. Grant those Snowflake users the role `AGENTS_SFDC_USER`, and make sure their network policy allows the SPCS NAT
      range ([Network modes](#8-network-modes)).
    - In Lightning App Builder, open the shipped page **Snowflake_Agents_Account** and activate it as the Account record page
      (org default or per app), or drag **Snowflake Agent Chat** onto an existing page. Set *Agent (DB.SCHEMA.AGENT)* to override
      `DEFAULT_AGENT_FQN`, and *Context fields* for record pages. A new chat on the Account page looks like this:

    ![Account record page with the Snowflake Agent Chat component and an empty new chat](images/salesforce-account-page.png)

11. **Check the install.**

    ```bash
    bash apps/salesforce/scripts/validate-env.sh --live
    bash apps/salesforce/scripts/smoke-test.sh
    ```

    `--live` checks the `sf` login, the Worker's secret names and probes the edge for drift between `.env` and what is deployed
    (auth mode, `ALLOWED_ORIGIN`, `SPCS_BASE`, `SPCS_PAT`, the container's auth mode). On the Snowflake side it checks the
    connection's account, that `AGENTS_SFDC_USER` has the agent and the endpoint and no secret grants, and that `AGENTS_SFDC_SVC`
    has a network policy. It sends no credential. The smoke test checks the service is `READY` through `SNOWFLAKE_CONNECTION`
    (or `CONN=<conn>`). Then open the page and ask a question ([Verify](#10-verify)).

## 5. Updates

| Change | Run |
|---|---|
| Server code (`salesforce-server`, `cortex-server`) | `deploy-spcs.sh` (builds, pushes, rolls onto the new digest, smoke test) |
| UI code (`salesforce`, `chat-core`) | `deploy-sfdc.sh`. Users then hard-reload the Lightning page ([S20](salesforce-troubleshooting.md#s20)). |
| Server and UI | `deploy-spcs.sh`, then `deploy-sfdc.sh` |
| Org metadata only (Apex, LWC, custom metadata) | `deploy-sfdc.sh --no-build` |
| Edge code or an edge secret | edit `.env`, `set-edge-secrets.sh`, then `deploy-edge.sh` |
| A container secret (`CONFIG.*`) | edit `.env`, `fill-secrets.sh --apply --restart` |
| `SALESFORCE_EDGE_URL` | `deploy-sfdc.sh` (the CSP Trusted Site and custom metadata follow) |

**Spec changes.** `deploy-spcs.sh` without `--create` keeps the deployed spec and swaps only the image digest, so an edit to
`service_spec.yml` (write-back ceiling, feature flags, auth mode) does not reach a running service through it. Apply it as
SYSADMIN: `DESCRIBE SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC`, copy `spec`, make the same edit, then
`ALTER SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC FROM SPECIFICATION $$ ... $$`. Later `deploy-spcs.sh` runs keep the edit.

**Switching the auth mode.**

1. Set `SALESFORCE_AUTH_MODE` in `.env` and fill the keys the new mode needs ([Auth modes](#7-auth-modes)).
2. `fill-secrets.sh --apply`.
3. Change `SALESFORCE_AUTH_MODE` in the live spec as above. `keypair-service` also needs `SALESFORCE_ALLOW_KEYPAIR: "1"`,
   `SNOWFLAKE_USER` and the `SNOWFLAKE_PRIVATE_KEY` secret mount, which `deploy-spcs.sh --create` adds; in a non-production
   account, dropping and re-creating the service is simpler (the ingress URL then changes: `deploy-spcs.sh --create` stops on the
   old `SPCS_BASE`; run `deploy-spcs.sh --no-build --update-env`, then `set-edge-secrets.sh`).
4. `set-edge-secrets.sh`, then `deploy-edge.sh`; then `deploy-sfdc.sh --no-build` (the custom metadata carries the mode).
5. `validate-env.sh --live` reports any side that still runs the old mode ([S16](salesforce-troubleshooting.md#s16)).

## 6. Per-environment checklist

Every value below changes per org or per Snowflake account. Nothing else does.

| Value | Where it comes from | Used by |
|---|---|---|
| `SF_ORG_ALIAS` | Your choice at `sf org login web -a` | every org script |
| `SF_LOGIN_URL` | `https://login.salesforce.com`, `https://test.salesforce.com` (sandbox) or the My Domain URL | login hints, e2e |
| `ALLOWED_ORIGIN` | The Visualforce origin ([Platform constraints](#2-platform-constraints)); read it from the frame | edge, container `ALLOWED_ORIGINS` |
| `SALESFORCE_JWT_ISSUER` | Setup > My Domain: `https://<mydomain>.my.salesforce.com` | edge, integration issuer |
| `SALESFORCE_JWT_AUDIENCE` | `SELECT CURRENT_ORGANIZATION_NAME() \|\| '-' \|\| CURRENT_ACCOUNT_NAME()`, as `https://<org>-<account>.snowflakecomputing.com` (lower case) | edge, integration audience, Apex `aud` |
| `SALESFORCE_JWT_PUBLIC_KEY` | `setup-cert.sh` from the org's `SnowflakeAgentsCert` | edge, integration key |
| `SALESFORCE_EDGE_URL` | The Worker (or Node edge) https origin | custom metadata, CSP Trusted Site |
| `SPCS_BASE` | Written by `deploy-spcs.sh` from `SHOW ENDPOINTS IN SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC` | edge |
| `SNOWFLAKE_CONNECTION` | Your `snow` connection for this account | every Snowflake script |
| `SNOWFLAKE_AGENTS_ROLE` | Default `AGENTS_SFDC_USER`; the JWT `scp` role | custom metadata, integration |
| `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST` | Your agent(s), `DB.SCHEMA.AGENT` | container secrets |
| Users' Federation ID | Each user's Snowflake `LOGIN_NAME` | Apex JWT `sub` |

A sandbox refresh copies the production metadata but changes the My Domain, the Visualforce origin and the issuer, and does not
copy certificates: redo steps 8 and 9 and update `ALLOWED_ORIGIN` against the sandbox's own edge.

## 7. Auth modes

`SALESFORCE_AUTH_MODE` selects the mode in `.env`, the container spec, the edge and the custom metadata; they must agree.
Details and lifetimes: [authentication-patterns.md](../authentication-patterns.md#salesforce).

| Mode | Identity | Notes |
|---|---|---|
| `external-oauth` (default) | The signed-in Salesforce user | Apex signs an RS256 JWT with `SnowflakeAgentsCert` (`Crypto.signWithCertificate`; `sub` = Federation ID, `aud` = account URL, `scp` = `session:role:<role>`, TTL `Jwt_Ttl_Seconds__c`, default 900 s, 60..3600). The edge `/session/jwt` verifies it against `SALESFORCE_JWT_PUBLIC_KEY`, issuer and audience, and seals it in the edge session. Snowflake maps `sub` to `LOGIN_NAME` through `AGENTS_SFDC_EXTOAUTH`. |
| `keypair-service` | `SNOWFLAKE_USER` (shared) | Pilot. The container needs `SALESFORCE_ALLOW_KEYPAIR: "1"` in its spec (not an edge setting; `deploy-spcs.sh --create` adds it) and an unencrypted PKCS#8 key. |
| `pat` | The `SNOWFLAKE_PAT` owner (shared) | Pilot. |
| `local-pat` | PAT owner | Dev only; refused in production or on a non-loopback bind unless `ALLOW_INSECURE_AUTH_MODE=1`. |

`keypair-service` and `pat` use `/session/service`: every Salesforce user acts as one Snowflake identity and the session lasts at
most 1 h. They need `SALESFORCE_SHARED_SECRET` (32+ characters, `openssl rand -base64 48`) on both the edge and the container.

**Service modes have no caller authentication.** The edge mints a service session for any request whose `Origin` header is in
`ALLOWED_ORIGIN`. Browsers set that header, but any other client (curl, a script) can send any value, so the Origin check is not
access control: anyone who can reach the edge can get a session and use the shared service identity's agents and data. Use these
modes only for pilots, behind Cloudflare Access, a WAF rule or an IP allowlist (for example Salesforce's published IP ranges plus
your own network), and grant the service role only what every caller may see.

**`external-oauth` token exposure.** The Apex-signed JWT is itself a Snowflake External OAuth token: its `aud` is the account URL
and its `scp` is the role, so Snowflake accepts it directly. It passes through the browser (Apex returns it to the LWC, the LWC
posts it to the Visualforce frame, and the SPA sends it to `/session/jwt`), so a script running in the Lightning or Visualforce
origin (XSS, a malicious managed package or browser extension) or a captured HAR file could replay it against Snowflake as that
user, within the user's network policy, until it expires. Keep the lifetime short: `Jwt_Ttl_Seconds__c` on the
`Snowflake_Agents_Config.Default` custom metadata record (Setup > Custom Metadata Types > Snowflake Agents Config > Manage
Records, or `customMetadata/Snowflake_Agents_Config.Default.md-meta.xml` before `deploy-sfdc.sh`). It defaults to 900 s and Apex
clamps it to 60..3600 s; 300 s is a reasonable floor, since the edge refuses a JWT with less than 60 s left. Keep each mapped
user's network policy restricted so a replayed token works only from the SPCS egress range.

## 8. Network modes

`NETWORK_MODE=public` (default), `hybrid` or `privatelink`; `--public`, `--hybrid` and `--privatelink` on `set-edge-secrets.sh`
and `deploy-edge.sh` override it. `hybrid` and `privatelink` deploy the Worker's `env.privatelink`, which reaches the private
ingress through the `SPCS_VPC` Workers VPC binding and fails closed without it; `SPCS_VPC_SERVICE_ID` must be set. See
[salesforce-private-connectivity.md](salesforce-private-connectivity.md).

Two network hops need Snowflake network policies:

- **Edge to SPCS ingress**, as `AGENTS_SFDC_SVC` with `SPCS_PAT`: `AGENTS_SFDC_INGRESS_POLICY` from `set-svc-network-policy.sh`.
- **Container to Cortex**, as the mapped user (`external-oauth`) or the shared identity, from the SPCS NAT range. Each mapped
  user's policy must allow that /24. A user whose policy does not gets 390422 ([S14](salesforce-troubleshooting.md#s14);
  finding the range: [The SPCS egress NAT](../spcs-nat.md)).
  Use a dedicated policy for test users; never widen a real person's policy to make a test pass.

## 9. Write-back and admin ceiling

The agent proposes actions in a `salesforce-action` fenced block. Kinds: `navigateToRecord`, `navigateToList`, `openUrl` (https
only), `updateField`, `createTask`.

Effective kinds = the server ceiling ∩ the kinds the page author enables in the component. It is default-deny. Navigation inside
Salesforce (`navigateToRecord`, `navigateToList`) runs once on the agent's reply. Writes (`updateField`, `createTask`) and
`openUrl` (which leaves Salesforce) wait for the user's **Confirm** click; the chip says exactly what will change, and **Cancel**
leaves the record untouched. DML goes through the LWC's `updateRecord` and `createRecord`, so Salesforce sharing, field-level security
and validation rules apply.

**Prompt injection.** Record fields in *Context fields* and anything the agent's tools return are text an outsider may control (a
web-to-case description, an email body). Such text can steer the agent into proposing an action, which is why writes and
`openUrl` need a click: read the Confirm prompt before you accept it, and enable `updateField` and `createTask` only on pages whose
users understand that.

- **Server ceiling.** The shipped `service_spec.yml` sets `SALESFORCE_ALLOW_WRITEBACK: "true"` and all five kinds in
  `SALESFORCE_WRITEBACK_KINDS`, so the ceiling is open and the component settings decide. To turn writes off org-wide, set
  `SALESFORCE_ALLOW_WRITEBACK: "false"` (or narrow the kinds) in the live spec ([Updates](#5-updates)). `SALESFORCE_ADMIN_CEILING`
  (JSON) overrides the individual settings.
- **Component.** *Allow actions* is off by default, and the default *Allowed actions* (`navigateToRecord,navigateToList,openUrl`)
  exclude `updateField` and `createTask`. A page author must opt in to writes per page.
- ***Context fields* is both the read context and the update allowlist.** The agent sees only those fields (after field-level
  security) and can update only those. It is told the list as `Updatable fields`; if it still asks for another field, the chip
  reads `Not applied: ...` and nothing changes.

![The agent updating the Account Industry field from the chat (2x speed)](images/salesforce-writeback.gif)

![Account record after the agent's updateField action, with the chat confirming the change](images/salesforce-writeback-applied.png)

The example lists `Industry` in *Context fields*. The capture replays a scripted agent reply; the update itself is real DML and is
restored afterwards.

## 10. Verify

`smoke-test.sh` runs these read-only checks; `deploy-spcs.sh` runs it at the end. It never needs a Salesforce session. It first
waits up to `SMOKE_WAIT_S` seconds (default 120) for the edge to answer cleanly.

| Check | Expect |
|---|---|
| Edge `/healthz` | 200, body `ok` (Worker and Node edge) |
| Unauthenticated `/api/agents` | 401 or 403 |
| Foreign `Origin` on `/api/*` and `/session/jwt` | 403 |
| GET `/api/config` with `Origin: <ALLOWED_ORIGIN>` | `Access-Control-Allow-Origin` echoes it |
| Junk JWT on `/session/jwt` | 400 or 401 |
| Response headers | CSP with `frame-ancestors` and no `localhost`; HSTS |
| `/api/token` and an encoded traversal to it | 404 |
| Oversize body, junk Bearer | rejected (413/400/401/403) |
| Service (with `snow` on `PATH` and `SNOWFLAKE_CONNECTION`, `CONN=<conn>` or `SERVICE` set) | `READY` |

`validate-env.sh --live` then compares `.env` with what is deployed: the `sf` CLI and org login, the Worker's secret names, the
edge's auth mode and `ALLOWED_ORIGIN` (through `/session/*`), and whether the edge reaches the container with `SPCS_BASE` and
`SPCS_PAT` and the container runs the same auth mode (through `/api/config`), and read-only Snowflake checks: the connection's
account, `AGENTS_SFDC_USER`'s agent and endpoint grants and no secret grants, and `AGENTS_SFDC_SVC`'s network policy. It sends no
credential and changes nothing. It does not read the org's metadata: `deploy-sfdc.sh` renders that from `.env` on every run.

Last, open the Lightning page as a user with the permission set and a Federation ID, and ask a question:

![The agent answering a question on the Account page](images/salesforce-chat-answer.png)

Offline checks (no org, no account): `npm test -w packages/salesforce`, `npm test -w packages/salesforce-server`,
`npm test -w packages/salesforce-edge`, `npm run test:lwc` in `apps/salesforce` (after `npm install` there) and `bash apps/salesforce/scripts/tests/dry-run.sh`.

## 11. Operations

**Logs.** Container:
`SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC', 0, 'agents-sfdc-app', 100);`.
Worker: `npx wrangler tail agents-embed-salesforce` (from `packages/salesforce-edge`). Apex: Setup > Debug Logs for the user.
No component logs a JWT, session or PAT.

**Service PAT (`SPCS_PAT`).** 90 days by default. Before it expires, run `mint-svc-pat.sh --apply --replace`: it removes the old
`AGENTS_SFDC_EDGE` token, mints a new one with the same `ROLE_RESTRICTION` and writes it to `.env`. Then run `set-edge-secrets.sh`
and `deploy-edge.sh` and check with `smoke-test.sh`. The edge fails from the moment the old token goes until the new one is pushed,
so run the three together.

**Signing certificate.** Salesforce self-signed certificates last one year by default. Create a new certificate, give it the API
name `SnowflakeAgentsCert` after renaming the old one (Apex signs with that name), run `setup-cert.sh`, then
`ALTER SECURITY INTEGRATION AGENTS_SFDC_EXTOAUTH SET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '<new key>';` so both keys verify during
the switch. Push the edge secrets, deploy the edge, then move the new key to `EXTERNAL_OAUTH_RSA_PUBLIC_KEY` and unset `_2`.

**Shared secret** (`pat`, `keypair-service`). New value in `.env`, `fill-secrets.sh --apply --restart`, `set-edge-secrets.sh`,
`deploy-edge.sh`. Sessions minted with the old secret stop working; users reload.

**Users.** Each user needs the `Snowflake_Agents_User` permission set and a Federation ID equal to a Snowflake `LOGIN_NAME` whose
network policy allows the SPCS NAT range ([Network modes](#8-network-modes)). Removing the permission set removes access.

**CLI upgrades.** `npm install -g @salesforce/cli@latest`, then check `sf --version` again ([S1](salesforce-troubleshooting.md#s1)).

## 12. Tear down

Check you are in the right Snowflake account first (`SELECT CURRENT_ACCOUNT_NAME();`) and the right org (`sf org display -o <alias>`).

**Salesforce.** Remove the component from every Lightning page that uses it, unassign the permission set
(Setup > Permission Sets > Snowflake Agents User > Manage Assignments), then:

```bash
sf project delete source -o "$SF_ORG_ALIAS" --source-dir apps/salesforce/force-app --no-prompt
```

Delete the certificate `SnowflakeAgentsCert` in Setup > Certificate and Key Management (the CLI cannot). Clear Federation IDs only
if nothing else uses them.

**Edge.** `npx wrangler delete agents-embed-salesforce` (and `--env privatelink` for a hybrid or privatelink install), or stop the
Node edge.

**Snowflake.** First the ingress policy: it cannot be dropped while a user carries it (001492), so the script unsets it from
`AGENTS_SFDC_*` users that carry it as their own policy, reports any other user and stops there
([The SPCS egress NAT, Tear down](../spcs-nat.md#tear-down)):

```bash
bash apps/salesforce/scripts/teardown.sh --drop-ingress-policy                 # plan
bash apps/salesforce/scripts/teardown.sh down --yes --drop-ingress-policy
```

Then back up the grants of `AGENTS_SFDC_USER` outside the app database (agent, warehouse, users) so a re-install gets them back:

```bash
bash scripts/role-grants.sh save --host salesforce --exclude-db AGENTS_SFDC_APP_DB   # apps/salesforce/.teardown/, gitignored
```

and drop the rest as ACCOUNTADMIN:

```sql
DROP SERVICE IF EXISTS AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC;
DROP SECURITY INTEGRATION IF EXISTS AGENTS_SFDC_EXTOAUTH;
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS AGENTS_SFDC_EAI;
DROP USER IF EXISTS AGENTS_SFDC_SVC;            -- also drops its PATs
DROP COMPUTE POOL IF EXISTS AGENTS_SFDC_APP_POOL;
DROP DATABASE IF EXISTS AGENTS_SFDC_APP_DB;      -- image repo, secrets, network rule
DROP ROLE IF EXISTS AGENTS_SFDC_USER;
```

Keep the agent, its tools and any test users' network policy if other hosts use them. After a re-install (§4), restore the role's
grants with `bash scripts/role-grants.sh replay --host salesforce`; it reports objects that no longer exist and runs the rest.

e2e stacks are different: `bash apps/salesforce/scripts/teardown.sh <mode> plan`, then `down --yes`. It only removes `E2E_` objects
and refuses the shared install's names; it leaves the shared ingress policy alone (only `--drop-ingress-policy` drops it). A scratch org goes with `sf org delete scratch -o <alias>`. The
[`salesforce-teardown`](../../skills/salesforce-teardown/SKILL.md) skill walks through both.

## 13. Migrating from CoWork

Earlier releases shipped as CoWork, with an Apex relay. Nothing from them is reused: the new install has its own names, so the two
can run side by side while you move users. Retire the old one afterwards, and treat its secrets as exposed.

**1. Rotate the old session secret first.** The CoWork custom metadata field `Session_Secret__c` held a shared secret in org
metadata, where admins, metadata reads and org backups can see it. Treat its value as leaked: change it now (or delete the record, step 3), and change any Worker,
SPCS secret or other system that used the same value. The new install never stores a secret in custom metadata.

**2. Find what is left in the org.** Names varied between releases, so list them rather than guessing:

```bash
for t in ApexClass ApexPage LightningComponentBundle StaticResource CustomObject CustomMetadata \
         NamedCredential RemoteSiteSetting CspTrustedSite PermissionSet FlexiPage CustomTab Certificate; do
  sf org list metadata -o "$SF_ORG_ALIAS" -m "$t" --json 2>/dev/null \
    | python3 -c 'import json,sys; [print(sys.argv[1], r["fullName"]) for r in json.load(sys.stdin).get("result") or [] if "cowork" in r["fullName"].lower() or "agentembed" in r["fullName"].lower()]' "$t"
done
```

Expect items such as the `Cowork_Config__mdt` type and its records, the `Cowork_Relay` named credential, the `Cowork_CartoBasemap`
CSP Trusted Site, the `AgentEmbedCert` certificate, Apex classes (`CoworkCortexClient`, `CoworkJwtService`, ...), the `coworkChat`
LWC, the `cowork` static resource, the `Cowork_User` permission set and, in some installs, the `Cowork_Thread__c` and
`Cowork_Answer__c` objects.

**3. Delete them.** Remove the old component from Lightning pages and utility bars, and unassign `Cowork_User`. Export
`Cowork_Thread__c` and `Cowork_Answer__c` records if you want to keep them (deleting an object deletes its data). Then delete
by name, for example:

```bash
sf project delete source -o "$SF_ORG_ALIAS" --no-prompt \
  -m CspTrustedSite:Cowork_CartoBasemap -m NamedCredential:Cowork_Relay -m ApexClass:CoworkCortexClient
```

Salesforce refuses to delete an item another item still references; delete the referencing item first. Delete `AgentEmbedCert`
in Setup > Certificate and Key Management.

**4. Snowflake.** The relay is retired: there is no replacement for it. List the old objects as ACCOUNTADMIN and drop the ones that
belong to the CoWork Salesforce install:

```sql
SHOW SERVICES LIKE 'COWORK%' IN ACCOUNT;
SHOW APPLICATIONS LIKE 'COWORK%';
SHOW INTEGRATIONS LIKE 'COWORK%';
SHOW DATABASES LIKE 'COWORK%';
SHOW USERS LIKE 'COWORK%';
SHOW ROLES LIKE 'COWORK%';
```

Typical names are `COWORK_SFDC_DB` (with the `COWORK_SFDC_RELAY` service), `COWORK_SFDC_APP`, `COWORK_SFDC_EXTERNAL_OAUTH`,
`COWORK_SFDC_USER` and a `COWORK_*_EAI`. Some `COWORK_*` objects may belong to an old Teams or Tableau install; check before you
drop. Revoke any PAT minted for the relay.

**5. Edge.** Delete the old `cowork-edge` Worker if it still exists (`npx wrangler delete cowork-edge`).

## Appendix A. Security model

- **Credential custody.** After sign-in the browser holds only the encrypted edge session (`X-Edge-Session`, a JWE under
  `EDGE_SESSION_SECRET`). It never holds `SPCS_PAT` or the signing key; the private key stays in Salesforce
  (`Crypto.signWithCertificate`) and the custom metadata holds no secret. In `external-oauth`, however, the Apex-signed JWT that
  the browser carries to `/session/jwt` is itself a Snowflake External OAuth token for the user, so script in the Lightning or
  Visualforce origin could replay it until it expires. Keep `Jwt_Ttl_Seconds__c` short ([Auth modes](#7-auth-modes)).
- **Origin checks.** The edge requires `Origin` to be in `ALLOWED_ORIGIN` before it mints a session, and every `/api` call must
  come from the origin that minted it. This stops other web pages from using a user's session through their browser; it is not
  caller authentication, because a non-browser client can send any `Origin`. The LWC and the Visualforce page each accept
  messages only from the other's exact origin.
- **User identity.** In `external-oauth`, every Cortex call runs as the Snowflake user whose `LOGIN_NAME` equals the Salesforce
  user's Federation ID, under `AGENTS_SFDC_USER` only (`ANY_ROLE_MODE = DISABLE`). The JWT lives at most `Jwt_Ttl_Seconds__c`
  (default 900 s).
- **Shared identity modes.** `pat` and `keypair-service` act as one Snowflake identity for every Salesforce user; Snowflake grants,
  not Salesforce sharing, decide what the agent can read. Anyone who can reach the edge can mint a service session by sending an
  allowed `Origin`, so put the edge behind Cloudflare Access or an IP allowlist and use these modes for pilots only.
- **Service PAT.** Minted with `ROLE_RESTRICTION = 'AGENTS_SFDC_USER'` and bound to `AGENTS_SFDC_INGRESS_POLICY`. Keep it, and every
  mapped user's network policy, restricted.
- **Write-back.** Default-deny at the component, capped by the server ceiling, run through LDS so sharing, field-level security and
  validation rules apply. Only in-app navigation runs on its own; `updateField`, `createTask` and `openUrl` (https only) wait for
  the user's Confirm click.
- **Edge hardening.** Path canonicalization, a 404 on `/api/token`, body size caps, CSP `frame-ancestors`, HSTS; bot paths do not
  exist on this edge.

## Appendix B. e2e and docs capture

Full detail: [`apps/salesforce/e2e/README.md`](../../apps/salesforce/e2e/README.md). The e2e suites are not part of `npm test`.

| Suite | Needs | Command (repo root) |
|---|---|---|
| `harness`, `edge-local` (PR) | Nothing live. `npm run build:salesforce:harness` first. | `npm run e2e:salesforce:pr` |
| LWC jest | `npm install` in `apps/salesforce` | `npm run test:lwc` (in `apps/salesforce`) |
| `features`, `live` | A deployed stack and a saved org session (`setup`), `.env.test` | `npx playwright test -c apps/salesforce/e2e/playwright.config.ts --project=setup --project=live` |
| `features-local-pat` | `E2E_SALESFORCE_LOCAL=1`, a user PAT; starts the server on :3017 and Vite on :5176 | `--project=features-local-pat` |
| Deploy-use-teardown cycle | An overlay `.env.e2e.<mode>`, a scratch org and a running Docker daemon | `bash apps/salesforce/e2e/run-cycle.sh <mode> --dry-run` |
| Docs capture | As `live`; `errors` is mocked | `npx playwright test -c apps/salesforce/e2e/playwright.capture.config.ts --project=errors` |

Live suites touch shared resources; ask the owners first:

| Resource | Touched by |
|---|---|
| Snowflake account (service, secrets, PATs) | `run-cycle.sh`, `deploy-*` scripts, `live` |
| Cloudflare account (Workers) | `run-cycle.sh`, `deploy-edge.sh`, `teardown.sh` |
| Salesforce org (metadata, an Account's `Industry`) | `deploy-sfdc.sh`, `live`, docs capture (restored in `finally`) |

`SF_FRONTDOOR_URL` and `sf org open --url-only` output carry a live session id: never log, paste or commit them. The saved session
in `apps/salesforce/e2e/.auth/` is gitignored. Review every captured image before committing.

## Appendix C. Environment reference

Each file is copied from its `.example`, is gitignored and should be `chmod 600`. Keep comments on their own line: the scripts read
everything after `=` as the value.

**`apps/salesforce/.env`** (install, every script):

| Key | Required | Notes |
|---|---|---|
| `SNOWFLAKE_ACCOUNT` | yes | Account identifier |
| `SNOWFLAKE_CONNECTION` | no | `snow` connection the scripts use when you pass no `-c` (else the default connection) |
| `SALESFORCE_AUTH_MODE` | yes | `external-oauth` (default), `pat`, `keypair-service` |
| `SF_ORG_ALIAS` | yes | sf CLI alias; no default |
| `SF_LOGIN_URL` | yes | `https://login.salesforce.com`, `https://test.salesforce.com` or a My Domain URL |
| `SALESFORCE_EDGE_URL` | yes | Edge https origin |
| `SPCS_BASE` | yes | Service ingress URL; `deploy-spcs.sh` writes it |
| `SPCS_PAT` | yes | `AGENTS_SFDC_SVC` PAT with `ROLE_RESTRICTION`; `mint-svc-pat.sh` writes it |
| `ALLOWED_ORIGIN` | yes | Visualforce origin(s), comma-separated |
| `SALESFORCE_JWT_ISSUER`, `SALESFORCE_JWT_AUDIENCE` | external-oauth | My Domain URL; hyphenated account URL |
| `SNOWFLAKE_AGENTS_ROLE` | external-oauth | Default `AGENTS_SFDC_USER` |
| `DEFAULT_AGENT_FQN` | yes | `DB.SCHEMA.AGENT` |
| `AGENT_ALLOW_LIST` | no | JSON array; empty = only the default |
| `SNOWFLAKE_PAT` | pat | Shared identity PAT |
| `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_FILE` | keypair-service | Unencrypted PKCS#8 PEM |
| `SNOWFLAKE_ACCOUNT_NAME` | no | Overrides the bootstrap value |
| `NETWORK_MODE`, `SPCS_VPC_SERVICE_ID` | no | `public` (default), `hybrid`, `privatelink` |
| `EDGE_WORKER_NAME` | no | Default `agents-embed-salesforce` |
| `EDGE_SESSION_SECRET` | auto | `set-edge-secrets.sh` |
| `SALESFORCE_JWT_PUBLIC_KEY` | auto | `setup-cert.sh` |
| `SALESFORCE_SHARED_SECRET` | pat, keypair-service | 32+ characters |

**`apps/salesforce/.env.dev`** (local dev only): `SALESFORCE_AUTH_MODE=local-pat`, `ALLOW_INSECURE_AUTH_MODE=1`,
`SALESFORCE_ALLOW_LOCALHOST_ORIGIN=1`, `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_PAT`, `SALESFORCE_SHARED_SECRET`.

**`apps/salesforce/.env.test`** (live e2e, from `.env.test.example`). The e2e loads it, then `.env.e2e.<E2E_OVERLAY>` (default
`.env.e2e.<E2E_AUTH_MODE>`) if present; neither overrides a variable already set in the shell.

| Key | Needed by | Notes |
|---|---|---|
| `SF_FRONTDOOR_URL` | `setup` | A one-time `sf org open --url-only` link; carries a session id, never commit it |
| `SF_LOGIN_URL`, `SF_USERNAME`, `SF_PASSWORD` | `setup` | Instead of `SF_FRONTDOOR_URL`. Neither is needed while the session saved in `e2e/.auth/user.json` is valid; when either is set, `setup` signs in again and replaces it, and an expired saved session fails `setup` with the command to renew it |
| `SALESFORCE_E2E_URL` | `live`, `features`, docs capture | Required: an Account record page with the component (activate `Snowflake_Agents_Account`), in the `SF_ORG_ALIAS` org |
| `SF_ORG_ALIAS` | docs capture (write-back shot) | With `SALESFORCE_EDGE_URL` from `.env`; the shot is skipped without them |
| `SF_LIGHTNING_URL` | none yet | Kept in the template |
| `SNOWFLAKE_PAT`, `SNOWFLAKE_ACCOUNT` | `features-local-pat` | A user PAT whose network policy allows this machine |

`E2E_AUTH_MODE` (shell variable, default `worker`) names the deployed auth mode under test; `E2E_SALESFORCE_LOCAL=1` selects
`features-local-pat`.

**`apps/salesforce/.env.node-edge`** (self-hosted Node edge, `docker run --env-file`): `PORT` (8080), `PUBLIC_ORIGIN`,
`TRUSTED_PROXY_HOPS` (0..10), `SPCS_BASE`, `SPCS_PAT`, `ALLOWED_ORIGIN`, `SALESFORCE_AUTH_MODE`, `EDGE_SESSION_SECRET`, the three
`SALESFORCE_JWT_*` keys (external-oauth) and `SALESFORCE_SHARED_SECRET` (pat, keypair-service).

**Container settings** (in `apps/salesforce/service_spec.yml` or the `CONFIG` secrets, not `.env`):

| Setting | Default in the shipped spec | Notes |
|---|---|---|
| `SALESFORCE_ALLOW_WRITEBACK` | `"true"` | Server ceiling switch; unset means off |
| `SALESFORCE_WRITEBACK_KINDS` | all five kinds | Ceiling kinds |
| `SALESFORCE_ADMIN_CEILING` | unset | JSON `{allowRecordContext, allowWriteback, writebackKinds}`; overrides the two above |
| `SALESFORCE_ALLOW_RECORD_CONTEXT` | `"true"` | Published in `/api/config`; the component does not enforce it yet. Use an empty *Context fields* to send none |
| `SALESFORCE_ALLOW_KEYPAIR` | unset | `"1"` required for `keypair-service` |
| `AGENT_ALLOW_LIST`, `DEFAULT_AGENT_FQN`, `ALLOWED_ORIGINS` | secrets | Written by `fill-secrets.sh` |
| `AGENTS_SECONDARY_ORIGIN` | unset | Also lists threads from another `origin_application` (`*` = every host's threads for the user); leave unset |
