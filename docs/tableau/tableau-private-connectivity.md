# Tableau private connectivity (optional)

Tableau deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) first for modes, prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [tableau-install.md](tableau-install.md) first.

> **Validation status.** Untested. Tableau reuses the edge core and Workers VPC binding that were validated for Teams, but no Tableau install has been run with `hybrid` or `privatelink`. Try it on a non-production Business Critical account first and report what you see, including error codes.

## Tableau names

| Object | Name |
|---|---|
| Database / pool | `AGENTS_TABLEAU_APP_DB`, `AGENTS_TABLEAU_APP_POOL` |
| Service user (owns `SPCS_PAT`) | `AGENTS_TABLEAU_SVC` |
| PAT user's ingress policy | `AGENTS_TABLEAU_INGRESS_POLICY`, created by `set-svc-network-policy.sh` |
| Worker | `agents-embed-tableau` (`packages/tableau-edge`) |
| Env file | `apps/tableau/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these. Tableau has no `AGENTS_TABLEAU_NETWORK` database or pool-policy objects in its scripts, so create them yourself if you apply the shared SQL.

## Modes

| Deployment | Edge | Notes |
|---|---|---|
| Tableau Cloud, `public` | Worker | Default |
| Tableau Cloud, `privatelink` | Worker `env.privatelink` | `SPCS_UPSTREAM=vpc` and an `SPCS_VPC` binding, deployed with `deploy-edge.sh --privatelink` |
| Tableau Server, `privatelink` | Node edge, `apps/tableau/edge.Dockerfile`, next to Tableau Server | Points at `privatelink_ingress_url`. See [`skills/tableau-deploy-edge-node`](../../skills/tableau-deploy-edge-node/SKILL.md) |

## Cloud: Worker through Workers VPC

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc) (run `wrangler vpc service create` from `packages/tableau-edge`).
2. In `apps/tableau/.env` set `NETWORK_MODE=privatelink`, `SPCS_VPC_SERVICE_ID=<service id>` and `SPCS_BASE=https://<privatelink_ingress_url>`.
3. `bash apps/tableau/scripts/validate-env.sh`. It rejects a missing or `REPLACE_*` `SPCS_VPC_SERVICE_ID` for `hybrid` and `privatelink`.
4. `bash apps/tableau/scripts/set-edge-secrets.sh` (adds `--env privatelink` when `NETWORK_MODE=privatelink`), then `bash apps/tableau/scripts/deploy-edge.sh --privatelink`. The script renders the id into a temporary config and runs `wrangler deploy --env privatelink`; it never edits `wrangler.jsonc`.
5. Verify the edge probe returns `401`, then open the extension and chat. Chat is the first request that crosses the tunnel ([TBPL1](#tbpl1-edge-misconfigured-500-after-deploy-edgesh---privatelink)).

`hybrid` needs only the container change (host mode below) and the policy work; the edge is unchanged.

## Policies

Each hop is checked against a different policy; see the table in [tableau-install.md § 4 Network policies](tableau-install.md#network-policies).

- **PAT user (edge to ingress).** `bash apps/tableau/scripts/set-svc-network-policy.sh` is a dry run. It builds `AGENTS_TABLEAU_INGRESS_POLICY` from the Cloudflare IPv4 ranges, any `--nat-cidr` you pass, and any existing extras. It prints the `/24` of each IP `LOGIN_HISTORY` shows as blocked (`390422`) as a candidate and adds them only with `--allow-observed` ([spcs-nat.md](../spcs-nat.md) explains confirming the pool NAT first). Add `--apply` to apply it, `--replace` to override an existing user-level policy, and `--user` to name the user (default `AGENTS_TABLEAU_SVC`, never `SNOWFLAKE_USER`; it must be an `AGENTS_TABLEAU_*` user). Account-level policies are untouched. For `privatelink`, the PAT user's endpoint-ID rule from the [shared network SQL](../private-connectivity.md#74-network-sql-accountadmin) is added on top and is not enforced as observed ([PL9](../private-connectivity.md#pl9-the-pat-still-works-from-the-internet)).
- **`external-oauth`.** The Cortex call uses the mapped user's token, and the policy that applies is the **External OAuth security integration's**, not the user's ([T10](tableau-troubleshooting.md#t10-network_policy_blocked-after-entra-sign-in-external-oauth)). With `account` host mode keep the NAT `/24` on that integration (`ALTER SECURITY INTEGRATION ... SET NETWORK_POLICY`). A `COMPUTE_POOL` rule on the integration is only meaningful in `internal` mode, which does not work for user tokens.
- **`snowflake-oauth`.** The integration's policy governs `/oauth/token-request` and Cortex; the browser IP is checked against the signing-in user's ([T9](tableau-troubleshooting.md#t9-sign-in-502-invalid_client-snowflake-oauth)).

## Host mode

Keep `SNOWFLAKE_HOST_MODE=account`. Under `SNOWFLAKE_HOST_MODE=internal` every forwarded user token fails with `395090` ([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)); that covers `snowflake-oauth`, `external-oauth`, `pat` and `local-pat`. `internal` works only for the SPCS service identity.

## Tableau Server: Node edge

Build `docker build -f apps/tableau/edge.Dockerfile -t agents-tableau-edge .` (build arg `VITE_TABLEAU_AUTH_MODE`, default `pat`; runs as `node`, `PORT=8080`, `TAB_DIST_ROOT=/app/dist`). It serves the extension, and proxies `/api/*` and `/oauth/*` to `privatelink_ingress_url`. Run it as in [the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge), without the Teams-only bot variables. Set `ALLOWED_ORIGIN` to the bare https origin of Tableau Server.

## Tableau failures

Shared failures PL1 to PL14 apply; the Tableau equivalents of the Teams-numbered ones are noted in each entry.

### TBPL1. `Edge misconfigured` 500 after `deploy-edge.sh --privatelink`

**Symptom.** Every `/api/*` and `/oauth/*` call returns `500 {"error":"Edge misconfigured"}`.

**Cause.** The privatelink Worker deployed without a real `SPCS_VPC` binding, or `SPCS_UPSTREAM` is wrong ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)). The Worker fails closed rather than send the PAT over the internet.

**Fix.** Set a real `SPCS_VPC_SERVICE_ID` in `apps/tableau/.env`, run `validate-env.sh`, then `deploy-edge.sh --privatelink`. Avoid a bare `wrangler deploy`: it uses the placeholder id.

**Verify.** `wrangler tail agents-embed-tableau` shows no `Edge misconfigured` lines and a chat streams.

### TBPL2. `395090` after setting `SNOWFLAKE_HOST_MODE=internal`

**Symptom.** Sign-in works but chat fails with upstream `401` `395090` ("Please use OAuth") in every auth mode except a service identity.

**Cause.** [PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal): the internal host accepts only the SPCS service token.

**Fix.** Set `SNOWFLAKE_HOST_MODE: account` in the live spec and roll the service. Keep the NAT policy on the integration (T9 or T10).

**Verify.** A new chat streams and the container log has no `395090`.

### TBPL3. `390422` or `invalid_client` after adding a `COMPUTE_POOL` or endpoint rule

**Symptom.** After changing a policy for private connectivity, sign-in returns `invalid_client` (`snowflake-oauth`) or `network_policy_blocked` (`external-oauth`).

**Cause.** A policy on the security integration was replaced with one that cannot match SPCS public egress ([PL1](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink), [PL11](../private-connectivity.md#pl11-account-network-policy-blocks-the-containers-egress-account-host-mode)). A blocked token request comes back as `invalid_client`, not a network error.

**Fix.** Put the NAT `/24` back on the integration ([T9](tableau-troubleshooting.md#t9-sign-in-502-invalid_client-snowflake-oauth), [T10](tableau-troubleshooting.md#t10-network_policy_blocked-after-entra-sign-in-external-oauth)). Back up the current policy value before you change it.

**Verify.** `LOGIN_HISTORY` shows successes from the SPCS egress range.

### TBPL4. Tableau Server cannot reach the Node edge or the ingress

**Symptom.** The extension loads but `/api/*` fails, or the extension does not load.

**Cause.** Either the Node edge host does not resolve `privatelink_ingress_url` ([PL2](../private-connectivity.md#pl2-nxdomain-for-a-privatelink-host)), the PAT user's policy rejects the host's address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)), or `ALLOWED_ORIGIN` does not match the Tableau Server origin.

**Fix.** Add the exact DNS record, rerun `set-svc-network-policy.sh` after adding the host's egress address as an extra, and set `ALLOWED_ORIGIN` to the bare https origin.

**Verify.** `curl` from the edge host to `/healthz` on the ingress returns `200` with `Authorization: Snowflake Token="<PAT>"`.
