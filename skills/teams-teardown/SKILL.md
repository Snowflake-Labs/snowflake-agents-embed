---
name: teams-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Teams (Unofficial) stacks. For a throwaway e2e run stack, wraps
  apps/teams/scripts/teardown.sh (plan, confirm, down, verify). For the long-lived Path A, Path B
  or privatelink install, follows a manual runbook. Use when the user asks to tear down, wipe,
  uninstall or greenfield the Teams app or an e2e run.
user-invocable: true
allowed-tools:
  - read
  - bash
---

## What it does

Two cases. Pick one before doing anything:

1. **A run stack** (names carry `E2E_<RUN>`, made by an e2e cycle): use the script. This is the normal path.
2. **A long-lived install** (Path A, Path B, privatelink): follow the manual runbook below.

**Both destroy shared resources.** Confirm with the user before running anything that changes state. Do **not** run
this skill while only authoring or reviewing it. Never print a secret.

## Run stack: use the script

`<run>` is 1-8 lowercase letters or digits. From the repo root:

```bash
bash apps/teams/scripts/teardown.sh <run> plan            # read-only: every object as exists/missing
bash apps/teams/scripts/teardown.sh <run> down --yes      # only after the user confirms the plan
bash apps/teams/scripts/teardown.sh <run> plan --verify   # must exit 0: nothing left
```

Steps: show the `plan` output and confirm; run `down --yes`; run `plan --verify`. If `down` exits non-zero, show
which step failed and re-run it (every step is idempotent).

- Refuses a bad run id, a name without the E2E marker, any protected long-lived name, and a snow connection whose
  `CURRENT_ACCOUNT_NAME()` differs from `SNOWFLAKE_ACCOUNT`. `down` needs `--yes`.
- Removes, in order: the run's Teams sideload (only if its overlay `apps/teams/.env.e2e.<run>` holds `TEAMS_APP_ID`),
  the Azure Bot `agents-teams-bot-e2e-<run>`, the Worker `agents-teams-e2e-<run>`, the service, EAI, network policy,
  OAuth integration, the PAT, schema `CONFIG_E2E_<RUN>`, then the overlay and manifest. The run's network policy is
  always dropped (there is no `--drop-ingress-policy`: it is per run): the script first unsets it from the
  `AGENTS_TEAMS_*` and `TEAMS_E2E_*` users that carry it; any other user on it is reported and left, and the drop fails.
  The run stack has no role of its own, so no grants are saved.
- `--keep-worker` leaves the Worker; `--app` also runs `snow app teardown` for the run's application
  `AGENTS_TEAMS_E2E_<RUN>_APP` (never the package or listing); `-c <conn>` picks the snow connection.
- Leaves in place: the resource group `agents-teams-rg`, Entra apps, `AGENTS_TEAMS_APP_POOL`, `AGENTS_TEAMS_SVC`,
  `CORTEX_TEAMS_OAUTH`, `AGENTS_TEAMS_APP_DB`, and every other host's objects.

## Keep (long-lived install)

- Other hosts' Snowflake objects, Workers and Pages projects.
- Cortex agents (`DEFAULT_AGENT_FQN`) and the `SUPERSTORE` database (ask before dropping).
- Roles `AGENTS_TEAMS_USER` and `COWORK_TEAMS_USER`. If the user asks to drop `AGENTS_TEAMS_USER` too, first run
  `bash scripts/role-grants.sh save --host teams --exclude-db AGENTS_TEAMS_APP_DB` (writes the gitignored
  `apps/teams/.teardown/AGENTS_TEAMS_USER.sql`), and after the re-install `bash scripts/role-grants.sh replay --host teams`.
- `CORTEX_TEAMS_OAUTH`, `AGENTS_TEAMS_APP_POOL`, `AGENTS_TEAMS_SVC` and the services in `AGENTS_TEAMS_APP_DB`, unless the
  user asked for a full wipe. Even then, only its network policy is unset by default.
- `AGENTS_TEAMS_APP_DB` (the docs keep it; drop it only on an explicit full-wipe request).
- Stray Workers or Pages projects not named below (e.g. `cowork-teams`). Mention them; do not delete.
- Private-connectivity infrastructure outside Snowflake: the Workers VPC service, the `cloudflared` tunnel and VM,
  private DNS records, and the cloud private endpoint. Mention them; do not delete.
- `SYSTEM$ENFORCE_PRIVATELINK_ACCESS_ONLY()` if it was run. It is account-wide; revert with
  `SYSTEM$DISABLE_PRIVATELINK_ACCESS_ONLY()` only on an explicit request.
- The Entra app behind `BOT_APP_ID` / `OBO_CLIENT_ID`. Never `az ad app delete`, except a throwaway app created for a
  privatelink test (Azure variant step 5, explicit confirmation).
- The live resource group `agents-teams-rg` (delete the **bot resource** only), `ACCOUNT_VPN_POLICY_SE`, and `apps/teams/.env`.

## Prerequisites

- `snow`, `az`, `npx wrangler`, `python3`, `curl`.
- `snow` default connection able to run `ACCOUNTADMIN` SQL and `snow app teardown`.
- `az login` to `AZURE_TENANT_ID` from `apps/teams/.env`.
- Wrangler already logged in (`npx wrangler login` once). Run it from `packages/teams-edge`.
- `apps/teams/.env` keys: `TAB_BASE_HOST` or `TAB_BASE_URL`, `TEAMS_APP_ID`, `TEAMS_TOKEN` (refresh with `teams-refresh-token` if lookup is 401), `BOT_APP_ID` (kept; only verified). Worker name: `EDGE_WORKER_NAME`, else legacy `PAGES_PROJECT`, else the first label of a `*.workers.dev` `TAB_BASE_HOST` (a `*.pages.dev` host maps to its name minus `.pages.dev`), else `agents-embed-teams`.

Invoke from repo root. Scripts under `apps/teams/scripts/` are not executable.

## Manual runbook (long-lived install)

Run these steps yourself, confirming each group with the user. The script above does not cover them.

### 0. Preflight (read-only)

Several `snow` connections may exist. Confirm the default one is the account in `SNOWFLAKE_ACCOUNT` and the one hosting the SPCS ingress, and list what is installed:

```sql
SELECT CURRENT_ACCOUNT_NAME();
SHOW APPLICATIONS;
SHOW APPLICATION PACKAGES;
SHOW DATABASES LIKE '%TEAMS%';          -- includes AGENTS_TEAMS_NETWORK if the network SQL ran
SHOW NETWORK POLICIES LIKE '%TEAMS%';
```

Also `az group exists` for both resource groups, and from `packages/teams-edge`: `npx wrangler deployments list --name <worker>` and `npx wrangler pages project list` (legacy). Show the user the results and get confirmation.

### 1. Snowflake

```bash
cd apps/teams/native-app
snow app teardown --cascade --force --no-interactive
```

“does not own any application object / package” does **not** mean the app is gone. That command only finds the provider-side names (`agents_teams_app`, `agents_teams_package`). A consumer install from a listing carries its own name (e.g. `SNOWFLAKE_AGENTS_FOR_TEAMS`), so check `SHOW APPLICATIONS` from step 0 and drop whatever Teams app is listed:

```sql
DROP APPLICATION IF EXISTS <installed-teams-app> CASCADE;
```

Path A services and the pool (SYSADMIN, then ACCOUNTADMIN), only on a full-wipe request:

```sql
DROP SERVICE IF EXISTS AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS;
DROP COMPUTE POOL IF EXISTS AGENTS_TEAMS_APP_POOL;
DROP SECURITY INTEGRATION IF EXISTS CORTEX_TEAMS_OAUTH;   -- signs every user out; ask first
```

Then, **EAI before DBs** (account-level EAIs may reference rules inside the old DB):

```sql
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS BOT_FRAMEWORK_EAI;
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS AGENTS_TEAMS_EAI;
DROP EXTERNAL ACCESS INTEGRATION IF EXISTS COWORK_TEAMS_EAI;

DROP DATABASE IF EXISTS COWORK_TEAMS_APP_DB;
DROP DATABASE IF EXISTS AGENTS_TEAMS_APP_DB;   -- full wipe only; the docs keep it

DROP NETWORK POLICY IF EXISTS COWORK_TEAMS_SPCS_POLICY;
DROP NETWORK POLICY IF EXISTS AGENTS_TEAMS_SPCS_POLICY;
DROP NETWORK POLICY IF EXISTS AGENTS_TEAMS_INGRESS_POLICY;
```

`AGENTS_TEAMS_SPCS_POLICY` is normally attached to the `CORTEX_TEAMS_OAUTH` integration and `AGENTS_TEAMS_INGRESS_POLICY` to `AGENTS_TEAMS_SVC` (`set-svc-network-policy.sh`). The `DROP` error names the attached object. By default print the error and continue. If the user confirmed removing those policies, detach first (before the `DROP`s above), then drop:

```sql
ALTER SECURITY INTEGRATION IF EXISTS CORTEX_TEAMS_OAUTH UNSET NETWORK_POLICY;
ALTER USER IF EXISTS AGENTS_TEAMS_SVC UNSET NETWORK_POLICY;
```

**Private connectivity** (only if step 0 shows `AGENTS_TEAMS_NETWORK` or `AGENTS_TEAMS_POOL_POLICY` / `AGENTS_TEAMS_PL_INGRESS_POLICY`; confirm first). The wizard's tab 8 (8c) or teams/teams-private-connectivity.md § 7.4 put `AGENTS_TEAMS_POOL_POLICY` on `CORTEX_TEAMS_OAUTH` and, in privatelink, `AGENTS_TEAMS_PL_INGRESS_POLICY` on the PAT user. Unset those two, drop the policies, then the rules database:

```sql
ALTER SECURITY INTEGRATION IF EXISTS CORTEX_TEAMS_OAUTH UNSET NETWORK_POLICY;
ALTER USER IF EXISTS AGENTS_TEAMS_SVC UNSET NETWORK_POLICY;
DROP NETWORK POLICY IF EXISTS AGENTS_TEAMS_POOL_POLICY;
DROP NETWORK POLICY IF EXISTS AGENTS_TEAMS_PL_INGRESS_POLICY;
DROP DATABASE IF EXISTS AGENTS_TEAMS_NETWORK;     -- AGENTS_TEAMS_POOL_RULE, AGENTS_TEAMS_PL_INGRESS_RULE
```

Before the `DROP DATABASE`, check whether any other policy references those rules (users whose own policy got the pool rule; the wizard's `POLICY_REFERENCES` query lists users with their own policy). If so, list them and stop for the user to decide; do not edit those users' policies. See [teams/teams-private-connectivity.md § 7.8](../../docs/teams/teams-private-connectivity.md#78-tear-down-private-connectivity).

Do not touch any other user, and never `ACCOUNT_VPN_POLICY_SE`.

**Privatelink test footprint** (a throwaway install such as the 2026-10-09 AWS validation the 2026-10-10 Azure validation or the 2026-10-11 GCP validation). Order that worked; confirm each group with the user first:

1. If `SYSTEM$ENFORCE_PRIVATELINK_ACCESS_ONLY` was run, first run `SELECT SYSTEM$DISABLE_PRIVATELINK_ACCESS_ONLY();` as ACCOUNTADMIN. If the laptop cannot reach the private host, use the SSM port-forward in [teams/teams-private-connectivity.md § 7.2](../../docs/teams/teams-private-connectivity.md#72-prerequisites).
2. Restore the bot messaging endpoint and `apps/teams/.env` / `wrangler.jsonc` to the pre-test values (repointing a live bot is user-visible; confirm).
3. Remove the test Entra identifier URI. `--identifier-uris` replaces the whole set, so re-send the original URIs and omit only the test one.
4. Cloudflare, in this order: test Worker, then the Workers VPC service, then the tunnel.
5. AWS: terminate the cloudflared EC2 host, delete its SSM parameter, remove the Route53 CNAMEs added for the SPCS ingress host. Keep the base PrivateLink endpoint and DNS unless the user says otherwise.
6. Snowflake, dependency order: unset the policies from the integration and users, then service, compute pool, integrations, users, network policies, databases, role.
7. Remove the sideloaded test app in Teams (step 4).

**Azure variant** (throwaway resource group, e.g. `agents-teams-az-rg`). Confirm each group first; never touch the live resource group (`agents-teams-rg`):

1. `az account show --query tenantId` must equal `AZURE_TENANT_ID`; `snow` must connect (laptop IP/VPN). If the laptop is blocked by the account policy, do the non-Snowflake steps first, then reconnect.
2. **Revoke before deleting the private endpoint:** `SELECT SYSTEM$REVOKE_PRIVATELINK('<private endpoint resource id>', '<az access token>')` (never print the token). After the endpoint is gone it fails with `502012` / `502004` and the authorization entry stays listed (inert; Snowflake support clears it).
3. Cloudflare, `--name` only: delete the test Worker, then `wrangler vpc service delete <id>`. Do not delete the tunnel yet.
4. `az group delete --name <rg> --yes`, then `az group wait --name <rg> --deleted` (VM, endpoint, DNS zones, VNet). Then delete the tunnel (`wrangler tunnel delete <id>`); it returns `1022` while `cloudflared` is still connected.
5. Throwaway bot and Entra app: find the bot's group with `az bot show`, delete the bot, and delete the Entra app by display name after checking its app ID differs from the live bot's. This is the only case where an Entra app may be deleted, and only with explicit confirmation.
6. Snowflake in dependency order (same as step 6 above), including any per-user allow-list policy created for the SPCS egress range.
7. Local: restore `apps/teams/.env` from the backup, revert only the `service_id` line in `packages/teams-edge/wrangler.jsonc` (not a blind `git checkout --`), delete temporary tunnel-token/key files (`rm -rf` for a key directory), and remove the generated manifest zip if it is untracked.

**GCP variant** (throwaway VPC and VM, e.g. `agents-teams-gcp-*`; run end to end on 2026-10-12; the revoke-first order worked, the reverse was not tried). Confirm each group first; never print the gcloud token:

1. `gcloud config get-value project` must be the test project; `snow` must connect (laptop IP/VPN).
2. **Revoke before deleting the forwarding rule:** `SELECT SYSTEM$REVOKE_PRIVATELINK('<gcp project id>', '<gcloud access token>')`. Authorization is per project, so revoking it affects every endpoint from that project; ask if the project holds other Snowflake endpoints.
3. Cloudflare, `--name` only: delete the test Worker, then `wrangler vpc service delete <id>`. Do not delete the tunnel yet.
4. GCP, checking each with a `gcloud ... list`: VM, then its service account; Cloud DNS records, then the three zones; forwarding rule, reserved address, subnet; Cloud NAT, router, IAP firewall rule; VPC. Delete any leftover Secret Manager token secret and confirm the instance had no `tunnel-token` metadata key.
5. Delete the tunnel (`1022` while `cloudflared` is connected).
6. Throwaway bot and Entra app as in the Azure variant (steps 5), Snowflake as in step 6 (including the per-user egress allow-list policy and rule), and Local as in step 7 (also delete `startup.sh` and any `tunnel_token` file).

Privatelink safety rules:

- Never run `SYSTEM$ENFORCE_PRIVATELINK_ACCESS_ONLY` without an explicit go-ahead and a confirmed admin recovery path (SSM port-forward or a VPC host with an ACCOUNTADMIN key). It did not block public logins in testing (PL10).
- Never print the PAT, the tunnel token or the Wrangler OAuth token.
- Tell the user not to share pasted `x-edge-session` values; they are live encrypted sessions.

### 2. Cloudflare (Teams only)

From `packages/teams-edge`. Resolve `<worker>` as in Prerequisites. **Never** delete `cowork-tableau`, `cowork-powerbi`, `cowork-sigma`, or other host Workers / projects. If `<worker>` is one of those, stop.

The Worker holds the service PAT as a secret. Delete it (no `--env`, even in privatelink):

```bash
npx wrangler delete --name <worker>
npx wrangler kv namespace delete --namespace-id <BOT_LINKS_KV_ID from apps/teams/.env>   # optional, confirm: signs every bot user out
```

Do not recreate an empty Worker. The workers.dev host lives under this account's subdomain, so nobody else can claim it, and the next `deploy-tab.sh` recreates it under the same name.

**Legacy Pages** (only if `pages project list` shows them). Derive the project from a `*.pages.dev` `TAB_BASE_HOST`:

```
PAGES_PROJECT=${TAB_BASE_HOST#https://}
PAGES_PROJECT=${PAGES_PROJECT%%/*}
PAGES_PROJECT=${PAGES_PROJECT%.pages.dev}
```

Delete, if present: `agents-embed-teams`, `cowork-embed-teams-staging`, `$PAGES_PROJECT` (e.g. `cowork-teams-app`).

```bash
npx wrangler pages project delete <name> --yes
```

On Wrangler `8000076` (too many deployments): do **not** give up. Purge deployments via the Pages API, then retry project delete:

1. Read the Wrangler OAuth token from `~/Library/Preferences/.wrangler/config/default.toml` or `~/.config/.wrangler/config/default.toml`. **Never print the token.**
2. `GET /accounts` then `GET /accounts/{id}/pages/projects/{name}` to find the account.
3. Page `GET .../deployments?page=&per_page=25`. If `result` is `null`, stop and say the deployments API cannot enumerate (Cloudflare must purge).
4. `DELETE .../deployments/{id}?force=true` in parallel. Ignore `8000034` (active production deployment).
5. `DELETE .../pages/projects/{name}` again.

A `*.pages.dev` name is global: once deleted, anyone can claim it. If the Entra app or the Teams manifest still trusts that host, recreate **only** `$PAGES_PROJECT` empty:

```bash
npx wrangler pages project create "$PAGES_PROJECT" --production-branch master
```

Then revoke the PAT itself (user runs): `ALTER USER AGENTS_TEAMS_SVC REMOVE PROGRAMMATIC ACCESS TOKEN AGENTS_TEAMS_INGRESS_PAT;` (re-mint later with `mint-svc-pat.sh --apply --replace`). Edge secrets (`SPCS_PAT`, `SPCS_BASE`, OBO, …) are gone with the Worker. That is intended.

### 3. Azure Bot

Delete the bot resource only. Keep the resource group `agents-teams-rg` and the Entra app:

```bash
az resource list -g agents-teams-rg --resource-type Microsoft.BotService/botServices --query "[].name" -o tsv
az bot delete -g agents-teams-rg -n <bot-name>      # agents-teams-bot (or agents-teams-bot-<first 8 of BOT_APP_ID>)
```

`apps/teams/scripts/lib/names.sh` (`bot_name`) is the single source for the bot name. Skip a bot that is already 404.
Delete a whole resource group only for a throwaway one (e.g. `agents-teams-az-rg` in the Azure variant). Legacy
`cowork-teams-rg`, if it still exists, may be deleted with `az group delete --name cowork-teams-rg --yes`.
If `az account show --query tenantId` differs from `AZURE_TENANT_ID`, stop and tell the user to `az login --tenant $AZURE_TENANT_ID`.

### 4. Sideloaded Teams app

Do **not** run `packages/teams-manifest/reinstall.sh` (it re-uploads). Reuse only its lookup + `DELETE`, with `TEAMS_APP_ID` and `TEAMS_TOKEN` from `apps/teams/.env`:

```
GET    https://teams.cloud.microsoft/api/mt/emea/beta/users/apps/entitlements
DELETE https://teams.cloud.microsoft/api/mt/emea/beta/users/apps/entitlements/<id>
```

Send `Authorization: Bearer $TEAMS_TOKEN`, `content-type: application/json`, `x-ms-client-type: web`, `x-ringoverride: general`. The response is `{"value": [...]}`; match `externalId == TEAMS_APP_ID` and `DELETE` its `id`, then list again to confirm it is gone. Do **not** use `.../definitionsv2`: that is the store catalog (paginated, several MB) and never contains a sideload. No match is success. HTTP 401/403 → run `teams-refresh-token` and retry this step only.

### 5. Verify

- `SHOW APPLICATIONS` / `SHOW APPLICATION PACKAGES` — SFDC + Tableau (+ `SNOWFLAKE`) only; no Teams app/package.
- `SHOW DATABASES LIKE '%TEAMS%'` — empty (no `AGENTS_TEAMS_NETWORK`).
- `SHOW EXTERNAL ACCESS INTEGRATIONS` — no `BOT_FRAMEWORK_EAI` / `*_TEAMS_EAI`; `COWORK_SFDC_EAI`, `COWORK_TABLEAU_EAI`, `COWORK_SIGMA_EAI`, `COWORK_POWERBI_EAI` remain.
- `SHOW NETWORK POLICIES LIKE '%TEAMS%'` — empty (if a policy could not be dropped because it is still attached, report which object).
- `SHOW ROLES LIKE '%TEAMS%'` — `AGENTS_TEAMS_USER` / `COWORK_TEAMS_USER` still there.
- `npx wrangler deployments list --name <worker>` — fails (Worker not found). `npx wrangler pages project list` — only an empty `$PAGES_PROJECT` (if recreated) plus non-Teams projects.
- `az bot show -g agents-teams-rg -n <bot-name>` — 404; `az group show --name agents-teams-rg` — still exists.
- `az ad app show --id $BOT_APP_ID` — still exists.

`apps/teams/.env` is unchanged. `SPCS_INGRESS_HOST` will be stale until the next Native App service exists.

## Known failure modes

- **`snow app teardown` reports no `agents_teams_app` / "Teardown is now complete"**: not proof the app is gone. Check `SHOW APPLICATIONS` and `DROP APPLICATION` the installed name (e.g. `SNOWFLAKE_AGENTS_FOR_TEAMS`). Leftover `DROP`s still run.
- **Legacy Pages `8000076`**: follow the deployment-purge path above. If the deployments API returns `null`, stop — you cannot finish the Pages delete without Cloudflare.
- **`wrangler delete` targets the wrong Worker**: never pass `--env privatelink` (it would address `<worker>-privatelink`); always pass `--name`.
- **`TEAMS_TOKEN` 401**: `teams-refresh-token`, then retry sideload uninstall only.
- **`az` tenant mismatch**: `az login --tenant $AZURE_TENANT_ID`.
- **`SYSTEM$REVOKE_PRIVATELINK` fails with `502012` / `502004`**: the Azure private endpoint was deleted first. Nothing to retry; record it and tell the user the entry is inert.
- **`wrangler tunnel delete` returns `1022`**: `cloudflared` is still connected. Delete the VM or resource group first, then retry.
- **`snow` fails with `250001`**: the laptop IP is blocked by the account network policy. Do not edit `ACCOUNT_VPN_POLICY_SE`; ask the user to connect the VPN.
- **Network policy `DROP` fails (still attached)**: leave it unless the user confirmed detaching; then unset it from the named integration/user only (see step 1).
- **Next install (out of scope)**: recreate the Bot Service with `teams-setup-tenant`; Native App via `native-app-release.sh`. [`deploy-tab.sh`](../../apps/teams/scripts/deploy-tab.sh) reads `--name` from `apps/teams/.env` — keep `EDGE_WORKER_NAME` / `TAB_BASE_HOST` unchanged so the host still matches Entra.
