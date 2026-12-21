# Tableau Native App (Path B)

Package Snowflake Agents for Tableau (Unofficial) as a Snowflake Native App. The provider builds the image and
releases a version; the consumer installs it and finishes setup in a Streamlit wizard. Read the
[Tableau install guide](tableau-install.md) first: auth modes, the admin ceiling and the Cloudflare edge are the same as in Path A.

> **Validation status.** Nothing in this guide has been run end to end on a live account. Steps marked **(untested)**
> follow from reading `apps/tableau/native-app/` only. Path A ([install § 2](tableau-install.md#2-install-path-a-standalone-spcs))
> is the validated route. Unlike the [Teams Native App](../teams/teams-native-app.md), the Tableau app is a thin package:
> there are no Entra tabs, no `CONFIGURE_OAUTH`, no `SET_SECRET` or `GRANT_ENDPOINT_ACCESS` procedures and no app
> specifications. Do not follow Teams steps that name those objects.

## Contents

- [B.1 Deploy](#b1-deploy)
- [B.2 Pending spec and leftover EAI](#b2-pending-spec-and-leftover-eai)
- [B.3 Streamlit setup wizard](#b3-streamlit-setup-wizard)
- [B.4 Edge Worker](#b4-edge-worker)
- [B.5 Failures](#b5-failures)
- [B.6 Tear down](#b6-tear-down)

## What ships

| Item | Value |
|---|---|
| Package / app | `agents_tableau_package` / `agents_tableau_app` (`apps/tableau/native-app/snowflake.yml`) |
| Stage | `stage_content.agents_tableau_stage` |
| Image (manifest) | `/agents_tableau_app_db/public/na_image_repo/agents-tableau-app:latest` |
| Privileges requested | `CREATE COMPUTE POOL`, `CREATE EXTERNAL ACCESS INTEGRATION`, `CREATE SECURITY INTEGRATION`, `BIND SERVICE ENDPOINT` |
| Application roles | `APP_PUBLIC`, `APP_ADMIN`; database role `CORTEX_USER` |
| References (all SECRET) | `DEFAULT_AGENT_FQN`, `AGENT_ALLOW_LIST`, `TABLEAU_SHARED_SECRET`, `OAUTH_CLIENT_PRIVATE_KEY`, `SNOWFLAKE_PRIVATE_KEY`, `EDGE_SPCS_PAT` |
| Default Streamlit | `CONFIG.SETUP_WIZARD` (see [TBN2](#tbn2-setup-wizard-is-missing)) |
| Service | `CONFIG.AGENTS_TABLEAU` in pool `CONFIG.AGENTS_TABLEAU_POOL` |
| Auth mode | `TABLEAU_AUTH_MODE: snowflake-oauth`, hardcoded in `services/service_spec.yml` |

## B.1 Deploy

### Provider: image, release, grants

1. **Image repository.** The manifest reads from `AGENTS_TABLEAU_APP_DB.PUBLIC.NA_IMAGE_REPO`, not the Path A `IMAGE_REPO`
   (see [I4](tableau-troubleshooting.md#i4-image_repo-vs-na_image_repo)). Create it once as SYSADMIN, then read its URL:

   ```bash
   snow sql -q "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_TABLEAU_APP_DB.PUBLIC.NA_IMAGE_REPO"
   snow sql -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_TABLEAU_APP_DB.PUBLIC"
   ```

2. **Build and push** the image as `agents-tableau-app:latest`. Always `--platform linux/amd64`; an arm64 image from an Apple
   Silicon laptop starts and then fails in the pool. Docker must be running.

   ```bash
   docker buildx build --platform linux/amd64 -f apps/tableau/Dockerfile \
     -t <repository_url>/agents-tableau-app:latest --push .
   ```

   Check the Dockerfile path against `apps/tableau/` before running. **(untested)**

3. **Release a version.** `scripts/native-app-release.sh` accepts only `teams` (it exits with `usage: ... teams [version]`
   for anything else), so run the three `snow` commands it wraps directly:

   ```bash
   cd apps/tableau/native-app
   snow app deploy --no-interactive
   snow app version create v1 --no-interactive --force --skip-git-check
   snow app run --version v1 --no-interactive
   ```

   `snow app run` creates or upgrades the provider's own test application object. **(untested)**

4. **Grants.** Pick the pool and EAI privileges the app asks for (the manifest lists them), and grant `IMPORTED PRIVILEGES`
   on `SNOWFLAKE` so the `CORTEX_USER` database role resolves. Run as ACCOUNTADMIN in the consumer account after install.

### Publish a listing

<!-- TODO screenshot: Provider Studio, new listing attached to agents_tableau_package. -->

1. Provider Studio, **Listings**, **+ Create listing**, then choose **Specified consumers** for a private listing.
2. Attach `agents_tableau_package` and set the default release directive to the version you created.
3. Add the consumer accounts and publish. **(untested)**

### Consumer: install

<!-- TODO screenshot: Marketplace/Private sharing, Get button on the Tableau listing. -->

1. Open the listing under **Data Products, Apps** and choose **Get**.
2. Approve the requested privileges when prompted: `CREATE COMPUTE POOL`, `CREATE EXTERNAL ACCESS INTEGRATION`,
   `CREATE SECURITY INTEGRATION`, `BIND SERVICE ENDPOINT`.
3. Open the app. It should land on the `CONFIG.SETUP_WIZARD` Streamlit (see [B.3](#b3-streamlit-setup-wizard)).

## B.2 Pending spec and leftover EAI

**There are no app specifications in the Tableau package.** `setup/setup.sql` defines no
`cortex_and_entra_egress` or other `EXTERNAL_ACCESS` specification, so the Teams approve-the-spec step does not apply, and
a leftover EAI from a dropped app is not tied to a pending spec.

What does apply:

- `CONFIG.CREATE_SERVER_SERVICE` creates the pool and the service but attaches **no external access integration**. If the
  container must reach Cortex or Snowflake over the public internet, the consumer must create the network rule and EAI and
  grant it to the app. The package does not do this. **(untested)**
- A leftover `AGENTS_TABLEAU_EAI` from a Path A install on the same account is not reused by the app. Drop or keep it
  deliberately; see [TBN4](#tbn4-service-cannot-reach-snowflake-or-cortex).
- The private spec `services/service_spec_private.yml` is **not selected by any procedure**. See [TBN3](#tbn3-privatelink-mode-has-no-effect-on-the-service).

## B.3 Streamlit setup wizard

<!-- TODO screenshot: Setup wizard, seven tabs. -->

The wizard is `streamlit/setup_wizard.py`. It has seven tabs, in this order:

| Tab | What it does |
|---|---|
| Secrets | Writes `TABLEAU_SHARED_SECRET` (32+ chars), `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_PRIVATE_KEY`, `OAUTH_REDIRECT_URI` and `DEFAULT_AGENT_FQN` with `ALTER SECRET CONFIG.<name> SET SECRET_STRING`. Empty fields are skipped; values are not shown again. |
| Auth mode | A selector (`snowflake-oauth`, `keypair-service`, `local-pat`) that **only shows a note**. It writes nothing. |
| Network | Calls `CONFIG.SET_NETWORK_MODE('public'\|'hybrid'\|'privatelink')`, which stores the value in the `NETWORK_MODE` secret. Also prints the endpoint-ID network rule and policy SQL. |
| Service | Calls `CONFIG.CREATE_SERVER_SERVICE(<edge origin>)`, falls back to `CONFIG.ROLL_SERVER_SERVICE`. **Show server status** calls `CONFIG.GET_SERVER_STATUS()` and returns `{public_url, privatelink_url}`. |
| Admin ceiling | Writes the JSON ceiling to `CONFIG.ADMIN_CEILING` (seeded with `allowWriteback:false`). See [install § 6](tableau-install.md#6-admin-ceiling). |
| Download .trex | Builds a `.trex` for the edge URL you enter. |
| Tableau allowlist | Reminder to allowlist the edge on the site with full data. |

Order of use: **Secrets**, **Admin ceiling**, **Service** (with the edge origin), then [B.4](#b4-edge-worker), then **.trex**.

Things the wizard does not do:

- The **Auth mode** tab does not change the service. The shipped spec hardcodes `snowflake-oauth`. Changing the mode means
  editing `services/service_spec.yml` and releasing a new version. ([TBN5](#tbn5-auth-mode-tab-has-no-effect))
- `SET_NETWORK_MODE` only records the value. It does not pick `service_spec_private.yml` or set `SNOWFLAKE_HOST_MODE`.
- `SNOWFLAKE_PRIVATE_KEY` and `EDGE_SPCS_PAT` are declared as references and created as secrets, but no tab writes them and the
  base spec does not mount them. `keypair-service` and `pat` modes are therefore not usable from the Native App as shipped.

## B.4 Edge Worker

The Worker, the secrets and the `.trex` are the same as Path A. Use the **Show server status** `public_url` as `SPCS_BASE`:

```bash
# apps/tableau/.env: SPCS_BASE=<public_url, with https://>, ALLOWED_ORIGIN, TABLEAU_SHARED_SECRET (match the wizard)
bash apps/tableau/scripts/set-edge-secrets.sh
bash apps/tableau/scripts/deploy-edge.sh --public
TABLEAU_EDGE_URL=https://<TAB_BASE_HOST> bash apps/tableau/scripts/smoke-test.sh   # edge only; SERVICE=<app service> CONN=<conn> adds READY
```

Then:

1. Create the service PAT user with a network policy and `ROLE_RESTRICTION`, as in [install § 2](tableau-install.md#2-install-path-a-standalone-spcs).
2. Grant it the endpoint role. For the app the service lives in the application's schema, so the grant targets the app,
   not `AGENTS_TABLEAU_APP_DB`:

   ```sql
   GRANT SERVICE ROLE agents_tableau_app.CONFIG.AGENTS_TABLEAU!ALL_ENDPOINTS_USAGE TO USER AGENTS_TABLEAU_SVC;
   ```

   (untested; use `SHOW SERVICES IN APPLICATION agents_tableau_app` to confirm the name.) See [T12](tableau-troubleshooting.md#t12-403-insufficient-privileges-at-ingress).
3. Run `set-svc-network-policy.sh --apply` if the edge is Cloudflare. See [Network policies](tableau-install.md#network-policies).

Worker name stays `agents-embed-tableau`; run Wrangler from `packages/tableau-edge`.

## B.5 Failures

IDs `TBN*` are stable. They are specific to the Tableau Native App; for everything else see
[tableau-troubleshooting.md](tableau-troubleshooting.md).

### TBN1. `native-app-release.sh tableau` prints usage

**Symptom.** `usage: ./scripts/native-app-release.sh teams [version]`, exit 1.

**Cause.** The script is Teams-only (`[[ "$APP" == "teams" ]]`).

**Fix.** Run `snow app deploy`, `snow app version create` and `snow app run` from `apps/tableau/native-app` ([B.1](#b1-deploy)).

### TBN2. Setup wizard is missing

**Symptom.** After install the app has no Streamlit, or the app page is empty.

**Cause.** `manifest.yml` sets `default_streamlit: CONFIG.SETUP_WIZARD`, but `setup/setup.sql` has no `CREATE STREAMLIT` for it
(unverified on a live install; check `SHOW STREAMLITS IN APPLICATION agents_tableau_app`).

**Fix.** If none is listed, the setup script needs a `CREATE STREAMLIT CONFIG.SETUP_WIZARD ... FROM '/streamlit'
MAIN_FILE = 'setup_wizard.py'` statement. Until then call the procedures directly as `APP_ADMIN`
(`CALL agents_tableau_app.CONFIG.CREATE_SERVER_SERVICE('https://<edge>')`) and set secrets with `ALTER SECRET`.

### TBN3. `privatelink` mode has no effect on the service

**Symptom.** `SET_NETWORK_MODE('privatelink')` succeeds, but the service still has a public endpoint and `SNOWFLAKE_HOST_MODE` is unchanged.

**Cause.** `CREATE_SERVER_SERVICE` and `ROLL_SERVER_SERVICE` both use `services/service_spec.yml`. Neither reads `NETWORK_MODE` or
selects `service_spec_private.yml` (which differs by `SNOWFLAKE_HOST_MODE: internal` and `enableCustomCredentials: true`).

**Fix.** For private ingress use Path A until the procedures pick the private spec, or roll with the private spec by hand
(`ALTER SERVICE ... FROM SPECIFICATION_TEMPLATE_FILE = 'services/service_spec_private.yml'`). **(untested)** Then follow
[private connectivity](tableau-install.md#5-network-modes). `395090` under `internal` is expected for forwarded user tokens.

### TBN4. Service cannot reach Snowflake or Cortex

**Symptom.** The service is `READY` but every turn fails; container logs show connection or DNS errors to Snowflake or Entra hosts.

**Cause.** No EAI is attached to `CONFIG.AGENTS_TABLEAU` and the package defines no egress specification.

**Fix.** Create the network rule and EAI in the consumer account, grant it to the app, and re-run `ROLL_SERVER_SERVICE`.
**(untested)** Read the log with `SYSTEM$GET_SERVICE_LOGS('agents_tableau_app.CONFIG.AGENTS_TABLEAU',0,'agents-tableau-app',400)`.

### TBN5. Auth mode tab has no effect

**Symptom.** You pick `keypair-service` or `local-pat` and sign-in still uses OAuth.

**Cause.** The tab only prints a note. The spec sets `TABLEAU_AUTH_MODE: snowflake-oauth`.

**Fix.** Edit `services/service_spec.yml`, release a new version and upgrade the app. `keypair-service` additionally needs
`SNOWFLAKE_PRIVATE_KEY` mounted, which the shipped spec does not do.

### TBN6. Service create fails: image not found

**Symptom.** `CREATE_SERVER_SERVICE` returns an error naming the image path, or the service goes to `FAILED`.

**Cause.** The image is not in `NA_IMAGE_REPO` at `agents-tableau-app:latest`, was pushed as arm64, or the app cannot read the repo.

**Fix.** Re-run [B.1](#b1-deploy) steps 1-2 with `--platform linux/amd64` and confirm with
`SHOW IMAGES IN IMAGE REPOSITORY AGENTS_TABLEAU_APP_DB.PUBLIC.NA_IMAGE_REPO`.

## B.6 Tear down

Confirm `SELECT CURRENT_ACCOUNT_NAME();` first. Keep Cortex agents, Teams objects and `apps/tableau/.env`.

```bash
cd apps/tableau/native-app && snow app teardown --cascade --force --no-interactive
```

Then check `SHOW APPLICATIONS`: a "does not own any application object" message does not mean it is gone. As ACCOUNTADMIN, also
drop what the app does not own: `AGENTS_TABLEAU_SVC` and its PAT, `AGENTS_TABLEAU_INGRESS_POLICY`, and any EAI you made for [TBN4](#tbn4-service-cannot-reach-snowflake-or-cortex).
Remove the Worker with `npx wrangler delete --name agents-embed-tableau` from `packages/tableau-edge` (optional). Consumer: drop the
installed app. Provider: unpublish the listing, then drop `agents_tableau_package`.
