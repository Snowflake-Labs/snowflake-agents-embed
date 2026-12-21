# Sigma private connectivity (optional)

Sigma deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes, prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [sigma-install.md](sigma-install.md) first.

> **Validation status.** Untested. Sigma reuses the edge core and Workers VPC binding validated for Teams, but no Sigma install has been run with `hybrid` or `privatelink`. Sigma has no Native App and no setup wizard. The only network policy a script builds is the ingress policy from `set-svc-network-policy.sh`; apply the shared private SQL by hand.

## Sigma names

| Object | Name |
|---|---|
| Database / pool / service | `AGENTS_SIGMA_APP_DB`, `AGENTS_SIGMA_APP_POOL`, `AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA` |
| PAT user / role / ingress policy | `AGENTS_SIGMA_SVC`, `AGENTS_SIGMA_USER`, `AGENTS_SIGMA_INGRESS_POLICY` |
| Worker | `agents-embed-sigma` (`packages/sigma-edge`) |
| Node edge image | `apps/sigma/edge.Dockerfile` |
| Env file | `apps/sigma/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these.

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/sigma/.env` set `NETWORK_MODE=privatelink` (or `hybrid`) and `SPCS_VPC_SERVICE_ID=<service id>`. `hybrid` and `privatelink` both deploy with the `SPCS_VPC` binding and `--env privatelink`; they differ only in the network policy you apply.
3. Leave `packages/sigma-edge/wrangler.jsonc` alone. `deploy-edge.sh` reads `SPCS_VPC_SERVICE_ID` from `apps/sigma/.env`, writes a temporary `wrangler.deploy.tmp.json` with the real id, deploys with `--env privatelink --config`, and removes the temp file. It refuses to run while the id is empty or a `REPLACE_*` placeholder. The committed placeholder stays in place.
4. `bash apps/sigma/scripts/validate-env.sh`, `bash apps/sigma/scripts/set-edge-secrets.sh` (it reads `NETWORK_MODE` from the env and takes only `--create`), then `bash apps/sigma/scripts/deploy-edge.sh --privatelink`.
5. Run the read-only `smoke-test.sh`, then chat from the plugin.

The Worker fails closed: if the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc` is missing, every `/api/*` call returns `500 {"error":"Edge misconfigured"}` instead of sending the PAT over the internet ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/sigma/edge.Dockerfile` and follow [the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the [`sigma-deploy-edge-node`](../../skills/sigma-deploy-edge-node/SKILL.md) skill.

## Auth modes and the private path

Sigma and the user's browser stay public in every network mode: the plugin is framed by `app.sigmacomputing.com` and loads from the edge's public https URL, and the sign-in popup reaches Snowflake or Entra over the internet. Only the edge to ingress hop is private. Private connectivity does not change the edge session or the `frame-ancestors` policy.

- `snowflake-oauth`: the container's token request and Cortex calls are checked against the security integration's policy, not the PAT user's. The signing-in user's browser must still reach `/oauth/authorize`.
- `external-oauth`: Entra is never private, so the EAI keeps `ENTRA_EGRESS`. The integration needs its own `NETWORK_POLICY`.
- `keypair-service`, `pat`: the PAT user's policy must allow the edge's private address and the compute-pool NAT `/24`.

Keep `SNOWFLAKE_HOST_MODE=account`. `internal` fails with `395090` for forwarded user tokens ([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)). The PAT user's policy must allow the edge's address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)). Cloudflare ranges apply in `public` and `hybrid` only. Never allowlist a private `10.x` or `0.0.0.0/0`, and never edit `ACCOUNT_VPN_POLICY_SE`.

## Sigma failures

### SGPL1. `deploy-edge.sh --privatelink` refuses to run

**Cause.** `SPCS_VPC_SERVICE_ID` in `apps/sigma/.env` is empty or still a `REPLACE_*` placeholder. **Fix.** Set it as in Deploy step 2, then re-run.

### SGPL2. Every `/api/*` returns 500 `Edge misconfigured` after a privatelink deploy

**Cause.** The `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc` is missing on the deployed Worker; this is the fail-closed path ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)). **Fix.** Redeploy with `bash apps/sigma/scripts/deploy-edge.sh --privatelink` (not a bare `wrangler deploy`, which skips the `env.privatelink` binding) after fixing `SPCS_VPC_SERVICE_ID`.

### SGPL3. Plugin loads but sign-in fails only in `privatelink`

**Cause.** The OAuth security integration's `NETWORK_POLICY` does not allow the egress ranges, which Snowflake reports as `invalid_client` ([SG9](sigma-troubleshooting.md#sg9-sign-in-502-invalid_client-snowflake-oauth)). **Fix.** Attach a policy from `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()` to the integration.

### SGPL4. 401 from the private ingress

**Cause.** The PAT user's policy does not allow the edge's private address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)). **Fix.** Add that address (a /24 or the published range) to `AGENTS_SIGMA_INGRESS_POLICY` after backing up the current value; never `0.0.0.0/0`.

## Troubleshooting

Use the shared failures PL1 to PL14. For symptoms that appear before private connectivity is enabled see [sigma-troubleshooting.md](sigma-troubleshooting.md).
