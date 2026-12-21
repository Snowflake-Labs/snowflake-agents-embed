---
name: tableau-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Tableau (Unofficial) stacks. For a throwaway e2e run stack, wraps
  apps/tableau/scripts/teardown.sh (plan, confirm, down, verify). For the long-lived Path A, Path B
  or Node edge install, follows a manual runbook. Use when the user asks to tear down, wipe,
  uninstall or greenfield the Tableau extension or an e2e run.
user-invocable: true
allowed-tools:
  - read
  - bash
---

## What it does

Two cases. Pick one before doing anything:

1. **A run stack** (names carry `E2E_<RUN>`, made by `e2e-stack.sh <mode> up --run <ID>`): use the script. This is the normal path.
2. **A long-lived install** (Path A, Path B, Node edge): follow the manual runbook below.

**Both destroy shared resources.** Confirm with the user before running anything that changes state. Do **not** run
this skill while only authoring or reviewing it. Never print a secret or PAT.

## Run stack: use the script

Modes: `snowflake-oauth | external-oauth | keypair-service | pat`. `<run>` is 1-8 lowercase letters or digits.

```bash
bash apps/tableau/scripts/teardown.sh <mode> plan --run <run>            # read-only: every object as exists/missing
bash apps/tableau/scripts/teardown.sh <mode> down --run <run> --yes --purge-overlays   # only after the user confirms the plan
bash apps/tableau/scripts/teardown.sh <mode> plan --run <run> --verify   # must exit 0: nothing left
```

Steps: show the `plan` output and confirm; run `down --yes`; run `plan --verify`. If `down` exits non-zero, show
which step failed and re-run it (every step is idempotent).

- Refuses a bad run id, a name without the E2E marker, any protected long-lived name, and a snow connection whose
  `CURRENT_ACCOUNT_NAME()` differs from `SNOWFLAKE_ACCOUNT`. `down` needs `--yes`.
- Removes, in order: the run's Cloud workbook and its site safe-list entry, the Worker, the service, the OAuth
  integration (snowflake-oauth, external-oauth), the keypair user and role (keypair-service), the secrets schema
  `CONFIG_<MODE>_E2E_<RUN>`, then the manifest. The overlay `apps/tableau/.env.e2e.<mode>-<run>` (and its OAuth key)
  is kept for the live e2e projects unless `--purge-overlays`.
- `--keep-worker` leaves the Worker; `--shared` also drops the shared NOGRANT and BLOCKED principals, their network
  policies (`AGENTS_TABLEAU_E2E_BLOCK_POLICY`, `AGENTS_TABLEAU_OAUTH_POLICY`) and the `AGENTS_TABLEAU_E2E_AUTH`
  authentication policy; `-c <conn>` picks the snow connection.
- Every network policy is dropped with `detach_and_drop_policy`: it is unset from the `AGENTS_TABLEAU_*` users that
  carry it first, and any other holder (another user, an integration, the account) stops the drop with a warning.
- `--drop-ingress-policy` (not with `--run`) also detaches and drops `AGENTS_TABLEAU_INGRESS_POLICY`, the service
  user's too. A greenfield step: the live edge stops reaching SPCS.
- Without `--run` it targets the long-lived per-mode stack, and the Cloud workbook and safe list are left alone.
- `e2e-stack.sh <mode> down` delegates to this script.
- Leaves in place: `IMAGE_REPO`, `AGENTS_TABLEAU_APP_POOL`, `AGENTS_TABLEAU_SVC`, every PAT, and the ingress policy
  unless `--drop-ingress-policy`.

## Keep (long-lived install)

- Teams: `AGENTS_TEAMS_*`, `CORTEX_TEAMS_OAUTH`, the Teams Worker, Entra apps.
- Cortex agents (`DEFAULT_AGENT_FQN`) and `SUPERSTORE`.
- Role `AGENTS_TABLEAU_USER` and user `AGENTS_TABLEAU_SVC` unless the user asks to drop them (PATs on that user are then useless).
  Before dropping the role, back up its grants (step 5).
- `apps/tableau/.env`.
- Path B application `AGENTS_TABLEAU_APP` unless the user asked for Native App teardown.
- Private-connectivity infra outside Snowflake (VPC service, tunnel, DNS). Mention; do not delete.
- Never edit `ACCOUNT_VPN_POLICY_SE`.

## Manual runbook (long-lived install)

Run `SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ROLE()` first and confirm it is the Tableau account. `snow -c` goes after the
subcommand. zsh: quote `!ALL_ENDPOINTS_USAGE` if you inspect grants.

0. Read-only: `SHOW SERVICES IN SCHEMA AGENTS_TABLEAU_APP_DB.PUBLIC`, `SHOW SECURITY INTEGRATIONS LIKE '%TABLEAU%'`,
   `SHOW NETWORK POLICIES LIKE '%TABLEAU%'`, and `cd packages/tableau-edge && npx wrangler whoami`. Show the user and confirm.
1. **Cloud (if a workbook was published):** unpublish it with
   `python3 apps/tableau/scripts/publish-workbook.py --env apps/tableau/.env --delete <workbook-name>`, then remove the edge
   from the site safe list with `python3 apps/tableau/scripts/site-extensions.py remove --yes --edge <edge-url> --env apps/tableau/.env`
   (it writes only with `--yes`).
2. **Node edge (self-hosted):** `docker stop` and `docker rm` the edge container and remove its SQLite volume
   (see `tableau-deploy-edge-node`). Mention the host it ran on.
3. **Worker (optional, confirm):** `cd packages/tableau-edge && npx wrangler delete --name <worker> --force`
   (`agents-embed-tableau` for the long-lived install).
4. SYSADMIN: `DROP SERVICE IF EXISTS AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU`.
5. ACCOUNTADMIN, in this order:
   - Per-mode stacks you created: drop their `AGENTS_TABLEAU_*` services and `CONFIG_*` schemas (`SHOW SERVICES LIKE 'AGENTS_TABLEAU%'`).
   - Integrations: `DROP SECURITY INTEGRATION IF EXISTS` for `AGENTS_TABLEAU_OAUTH` and each `AGENTS_TABLEAU_OAUTH_*` and
     `AGENTS_TABLEAU_EXTOAUTH*` listed in step 0. Drop them before the policies: an integration that names a policy
     blocks its drop, and the script will not unset it.
   - Policies (confirm first): `bash apps/tableau/scripts/teardown.sh <mode> plan --shared --drop-ingress-policy`, then
     `down --yes --shared --drop-ingress-policy --keep-worker`. It unsets each policy from the `AGENTS_TABLEAU_*` users that
     carry it (`AGENTS_TABLEAU_SVC` too) and drops `AGENTS_TABLEAU_INGRESS_POLICY`, `AGENTS_TABLEAU_E2E_BLOCK_POLICY`,
     `AGENTS_TABLEAU_OAUTH_POLICY` and `AGENTS_TABLEAU_E2E_AUTH`; it also removes that mode's long-lived e2e stack.
   - The service PAT: `ALTER USER AGENTS_TABLEAU_SVC REMOVE PROGRAMMATIC ACCESS TOKEN AGENTS_TABLEAU_INGRESS_PAT` (ask first; the
     live edge stops working; an older install may have another token name, see `SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER AGENTS_TABLEAU_SVC`).
   - Only if the user asked to drop the role: `bash scripts/role-grants.sh save --host tableau --exclude-db AGENTS_TABLEAU_APP_DB`
     (writes `apps/tableau/.teardown/AGENTS_TABLEAU_USER.sql`, gitignored), then `DROP ROLE AGENTS_TABLEAU_USER` and
     `DROP USER AGENTS_TABLEAU_SVC`. After a re-install, `bash scripts/role-grants.sh replay --host tableau` restores the
     agent, warehouse and data grants.
   - `DROP COMPUTE POOL IF EXISTS AGENTS_TABLEAU_APP_POOL`, `DROP INTEGRATION IF EXISTS AGENTS_TABLEAU_EAI`, `DROP DATABASE IF EXISTS AGENTS_TABLEAU_APP_DB`.
6. **Path B:** `cd apps/tableau/native-app && snow app teardown --cascade --force --no-interactive`, after confirmation.
   "does not own any application object" does not mean it is gone: check `SHOW APPLICATIONS` and
   `DROP APPLICATION IF EXISTS <installed-name> CASCADE`.
7. Verify: `SHOW SERVICES LIKE 'AGENTS_TABLEAU%'` empty; Worker gone only if step 3 ran; the workbook gone from the site.
   Do not rewrite `.env`.
