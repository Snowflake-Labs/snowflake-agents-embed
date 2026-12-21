# Power BI private connectivity (optional)

Power BI deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes, prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [powerbi-install.md](powerbi-install.md) first.

> **Validation status.** Untested. Power BI reuses the edge core and Workers VPC binding validated for Teams, but no Power BI install has been run with `hybrid` or `privatelink`. Power BI has no Native App and no setup wizard, and no script creates network policies. Apply the shared SQL by hand.

## Power BI names

| Object | Name |
|---|---|
| Database / pool / service | `AGENTS_POWERBI_DB`, `AGENTS_POWERBI_POOL`, `AGENTS_POWERBI_SVC` |
| Worker | `agents-embed-powerbi` (`packages/powerbi-edge`, no static assets) |
| Env file | `apps/powerbi/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these.

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/powerbi/.env` set `NETWORK_MODE=privatelink` and `SPCS_VPC_SERVICE_ID=<service id>`.
3. Replace `REPLACE_WITH_VPC_SERVICE_ID` in the `env.privatelink` `SPCS_VPC` binding of `packages/powerbi-edge/wrangler.jsonc`. `deploy-edge.sh --privatelink` refuses to run while the placeholder is present, and it edits that file in place, so review the diff and do not commit the real id.
4. `bash apps/powerbi/scripts/validate-env.sh`, `set-edge-secrets.sh --privatelink`, then `deploy-edge.sh --privatelink`.
5. Run the read-only `smoke-test.sh`, then chat from the visual.

The Worker fails closed: if the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc` is missing, every `/api/*` call returns `500 {"error":"Edge misconfigured"}` instead of sending the PAT over the internet ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/powerbi/edge.Dockerfile` and follow [the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the [`powerbi-deploy-edge-node`](../../skills/powerbi-deploy-edge-node/SKILL.md) skill.

## Auth modes and the private path

The visual runs in a sandboxed iframe with `Origin: null`, so the edge decides trust from the auth mode, not the browser origin. Private connectivity does not change that.

- `entra-sso`: the Power BI service and the user's browser stay public (Entra and Fabric are never private). Only the edge to ingress hop is private.
- `gateway`: needs `POWERBI_GATEWAY=1` on the edge. Policies are unchanged.
- `shared-secret`: unchanged, trusted tenants only.

Keep `SNOWFLAKE_HOST_MODE=account`. `internal` fails with `395090` for forwarded user tokens ([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)). The PAT user's policy must allow the edge's address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)). Cloudflare ranges apply in `public` and `hybrid` only if you add them yourself.

## Troubleshooting

Use the shared failures PL1 to PL14. For symptoms that appear before private connectivity is enabled see [powerbi-troubleshooting.md](powerbi-troubleshooting.md).
