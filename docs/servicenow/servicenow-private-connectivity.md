# ServiceNow private connectivity (optional)

This page covers only what differs for ServiceNow. Read the shared guide
[../private-connectivity.md](../private-connectivity.md) first. It covers modes, prerequisites, network SQL, private DNS, the
Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [servicenow-install.md](servicenow-install.md) before
starting here.

> **Validation status: untested.** ServiceNow reuses the edge core and Workers VPC binding validated for Teams. No ServiceNow
> install has run with `hybrid` or `privatelink` yet. Only the service user's policy is scripted (`set-svc-network-policy.sh`).
> Apply the shared account-level SQL by hand, after reviewing its rollback.

## ServiceNow names

The shared SQL uses `AGENTS_TEAMS_*` names. Use these ServiceNow names in their place:

| Object | Name |
|---|---|
| Database / pool | `AGENTS_SN_APP_DB`, `AGENTS_SN_APP_POOL` |
| Service | `AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN` (container `agents-sn-app`) |
| Service user (owns `SPCS_PAT`) | `AGENTS_SN_SVC` |
| PAT user's policy | `AGENTS_SN_INGRESS_POLICY` (from `set-svc-network-policy.sh`) |
| Worker | `agents-embed-servicenow` (`packages/servicenow-edge`, serves `/embed/` as static assets) |
| Edge deploy | `deploy-edge.sh --hybrid` or `--privatelink` |
| Node edge image | `apps/servicenow/edge.Dockerfile` |
| Env file | `apps/servicenow/.env` |

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/servicenow/.env`, set `NETWORK_MODE=privatelink` (or `hybrid`) and `SPCS_VPC_SERVICE_ID=<service id>`.
3. Run `bash apps/servicenow/scripts/validate-env.sh`. It fails while `SPCS_VPC_SERVICE_ID` is empty or a `REPLACE_*` placeholder.
4. Run `set-edge-secrets.sh --privatelink` (or `--hybrid`), then `deploy-edge.sh` with the same flag. Both write to the wrangler
   `privatelink` env, which carries the same static assets as the public one, so `/embed/` is unchanged.
5. Run the read-only `smoke-test.sh` and `validate-env.sh --live`. Then chat from a workspace record.

`deploy-edge.sh` never edits `packages/servicenow-edge/wrangler.jsonc`. It renders the VPC service id into a temporary
`wrangler.deploy.tmp.json`, deploys with `--env privatelink --config wrangler.deploy.tmp.json`, and deletes the temp file on exit.
The committed file keeps `REPLACE_WITH_VPC_SERVICE_ID`. If a run is killed and the temp file remains, delete it and do not commit it.

**Hybrid differs from the shared guide.** The ServiceNow edge scripts deploy `hybrid` exactly like `privatelink` (Workers VPC
binding, `SPCS_UPSTREAM=vpc`). To get the shared guide's `hybrid` (private Snowflake logins, public ingress), keep
`NETWORK_MODE=public` for the edge scripts and apply the shared account-level steps by hand. `deploy-spcs.sh` does not read
`NETWORK_MODE`.

The Worker fails closed. Without the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc`, every `/api/*` call returns
`500 {"error":"Edge misconfigured"}` ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/servicenow/edge.Dockerfile`. Then follow
[the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the
[`servicenow-deploy-edge-node`](../../skills/servicenow-deploy-edge-node/SKILL.md) skill.

## Auth and the private path

Only the hop from the edge to the ingress is private. The ServiceNow instance and the user's browser stay public, and the browser
must reach the edge's origin: a public Worker, or an internal Node edge on a network the users can reach. The instance itself never
calls the edge or Snowflake; the scoped app only signs the JWT that the browser carries.

- **Leave `SNOWFLAKE_HOST_MODE` unset (`account`).** `internal` fails with `395090` for forwarded user tokens
  ([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)).
- **The PAT user's policy must allow the edge's address**
  ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)).
- **`snowflake-oauth`:** the sign-in popup goes to Snowflake's public OAuth endpoints; the user's browser must reach them.

In the per-user modes, each mapped user's own network policy must also allow the path that the container's Snowflake calls arrive
on. Change a real person's policy only with their admin's approval. Never widen it to make a test pass.

## Troubleshooting

- Earlier symptoms (framing, sign-in, origin, bridge, write-back): [servicenow-troubleshooting.md](servicenow-troubleshooting.md).
- Shared private-path failures: PL1 to PL14 in [the shared guide](../private-connectivity.md).
- Failures specific to ServiceNow: SNPL1 to SNPL4 below.

<a id="snpl1"></a>
### SNPL1. `SPCS_VPC_SERVICE_ID is unset or a placeholder`

**Fix.** Set the real Workers VPC service id in `.env` ([N11](servicenow-troubleshooting.md#n11)). Do not put it in `wrangler.jsonc`.

<a id="snpl2"></a>
### SNPL2. The edge works in public mode but fails after `--privatelink`

**Symptom.** `validate-env.sh --live` reports `Worker ... has no secret <KEY>`.

**Fix.** The secrets went to the top-level env. Re-run `set-edge-secrets.sh --privatelink`, then `deploy-edge.sh --privatelink`.

<a id="snpl3"></a>
### SNPL3. `/api/*` returns `Edge misconfigured` 500 after a privatelink deploy

**Fix.** Deploy through `deploy-edge.sh --privatelink`, never a hand-run `wrangler deploy --env privatelink` against the committed
placeholder. Then see [PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink) and
[N19](servicenow-troubleshooting.md#n19).

<a id="snpl4"></a>
### SNPL4. `390422` on the Cortex hop after switching modes

**Fix.** Re-run `set-svc-network-policy.sh` for `AGENTS_SN_SVC` with the new source (`--nat-cidr`, then `--apply`). Then see
[PL1](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink) and [N14](servicenow-troubleshooting.md#n14).
