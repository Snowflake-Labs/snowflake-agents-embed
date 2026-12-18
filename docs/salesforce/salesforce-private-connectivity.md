# Salesforce private connectivity (optional)

Salesforce deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes,
prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete
[salesforce-install.md](salesforce-install.md) first.

> **Validation status.** Untested. Salesforce reuses the edge core and Workers VPC binding validated for Teams, but no
> Salesforce install has been run with `hybrid` or `privatelink`. Only the service user's policy is scripted
> (`set-svc-network-policy.sh`); apply the shared account-level SQL by hand, after reviewing its rollback.

## Salesforce names

| Object | Name |
|---|---|
| Database / pool | `AGENTS_SFDC_APP_DB`, `AGENTS_SFDC_APP_POOL` |
| Service | `AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC` (container `agents-sfdc-app`) |
| Service user (owns `SPCS_PAT`) | `AGENTS_SFDC_SVC` |
| PAT user's policy | `AGENTS_SFDC_INGRESS_POLICY` (from `set-svc-network-policy.sh`) |
| Worker | `agents-embed-salesforce` (`packages/salesforce-edge`, no static assets) |
| Edge deploy | `deploy-edge.sh --hybrid` or `--privatelink` |
| Node edge image | `apps/salesforce/edge.Dockerfile` |
| Env file | `apps/salesforce/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these.

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/salesforce/.env` set `NETWORK_MODE=privatelink` (or `hybrid`) and `SPCS_VPC_SERVICE_ID=<service id>`.
3. `bash apps/salesforce/scripts/validate-env.sh`. It fails while `SPCS_VPC_SERVICE_ID` is empty or a `REPLACE_*` placeholder.
4. `set-edge-secrets.sh --privatelink` (or `--hybrid`), then `deploy-edge.sh` with the same flag. Both write to the wrangler
   `privatelink` env.
5. Run the read-only `smoke-test.sh` and `validate-env.sh --live`, then chat from a Lightning page.

`deploy-edge.sh` never edits `packages/salesforce-edge/wrangler.jsonc`. It renders the VPC service id into a temporary
`wrangler.deploy.tmp.json` next to it, deploys with `--env privatelink --config wrangler.deploy.tmp.json`, and deletes the file on
exit. The committed file keeps `REPLACE_WITH_VPC_SERVICE_ID`; if a run is killed and the temp file remains, delete it and do not
commit it.

**Hybrid differs from the shared guide.** The shared guide's `hybrid` keeps the public ingress and leaves the edge unchanged. The
Salesforce edge scripts deploy `hybrid` exactly like `privatelink` (Workers VPC binding, `SPCS_UPSTREAM=vpc`). For the shared
guide's `hybrid` (private Snowflake logins, public ingress), keep `NETWORK_MODE=public` for the edge scripts and apply the shared
account-level steps by hand. The Salesforce `deploy-spcs.sh` does not read `NETWORK_MODE`: the service spec sets no
`SNOWFLAKE_HOST_MODE` (so `account`) and no `executeAsCaller`, which is what both modes need.

The Worker fails closed: without the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc` every `/api/*` call returns
`500 {"error":"Edge misconfigured"}` ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/salesforce/edge.Dockerfile` and follow
[the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the
[`salesforce-deploy-edge-node`](../../skills/salesforce-deploy-edge-node/SKILL.md) skill.

## Auth and the private path

The browser (Salesforce and the user's network) stays public; only the edge to ingress hop is private. The edge must be reachable
from users' browsers: a public Worker, or an internal Node edge on a network they can reach, with the origin in the CSP Trusted
Site. Leave `SNOWFLAKE_HOST_MODE` unset (`account`); `internal` fails with `395090` for forwarded user tokens
([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)). The PAT user's policy must allow the edge's
address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)).

In `external-oauth`, each user's own network policy must also allow the path the container's Snowflake calls arrive on. Change a
real person's policy only with their admin's approval; never widen it to make a test pass.

## Troubleshooting

Earlier symptoms (sign-in, origin, bridge, write-back): [salesforce-troubleshooting.md](salesforce-troubleshooting.md). Shared
private-path failures: PL1 to PL14. The Salesforce-specific ones:

<a id="sfpl1"></a>
### SFPL1. `SPCS_VPC_SERVICE_ID is unset or a placeholder`

`deploy-edge.sh` stops with this, or `validate-env.sh` reports `SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=...`. Set the real Workers VPC service id in `.env`
([S10](salesforce-troubleshooting.md#s10)). Do not put it in `wrangler.jsonc`.

<a id="sfpl2"></a>
### SFPL2. The edge works in public mode, fails after `--privatelink`

`validate-env.sh --live` reports `Worker ... has no secret <KEY>`. The secrets were pushed to the top-level env, not to
`privatelink`. Re-run `set-edge-secrets.sh --privatelink`, then `deploy-edge.sh --privatelink`
([S24](salesforce-troubleshooting.md#s24)).

<a id="sfpl3"></a>
### SFPL3. `/api/*` returns `Edge misconfigured` 500 after a privatelink deploy

The deploy ran without the VPC binding (for example a hand-run `wrangler deploy --env privatelink` against the committed
placeholder). Deploy through `deploy-edge.sh --privatelink`. Then see
[PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink).

<a id="sfpl4"></a>
### SFPL4. `390422` on the Cortex hop after switching modes

The service user's policy still lists the public NAT range. Re-run `set-svc-network-policy.sh` for `AGENTS_SFDC_SVC` with the
new source (`--nat-cidr`, then `--apply`; `--replace` drops the old entries), and see
[PL1](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink) and
[S14](salesforce-troubleshooting.md#s14).
