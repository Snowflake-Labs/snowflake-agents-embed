# Web SDK private connectivity (optional)

This page covers only what differs for the web SDK. Read the shared guide
[../private-connectivity.md](../private-connectivity.md) first. It covers modes, prerequisites, network SQL, private DNS, the
Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [web-sdk-install.md](web-sdk-install.md) before starting here.

> **Validation status: untested.** The web SDK reuses the edge core and Workers VPC binding validated for Teams. No web SDK
> install has run with `hybrid` or `privatelink` yet. Only the service user's policy is scripted (`set-svc-network-policy.sh`).
> Apply the shared account-level SQL by hand, after reviewing its rollback.

## Web SDK names

The shared SQL uses `AGENTS_TEAMS_*` names. Use these web SDK names in their place:

| Object | Name |
|---|---|
| Database / pool | `AGENTS_WEBSDK_APP_DB`, `AGENTS_WEBSDK_APP_POOL` |
| Service | `AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK` (container `agents-websdk-app`) |
| Service user (owns `SPCS_PAT`) | `AGENTS_WEBSDK_SVC` |
| PAT user's policy | `AGENTS_WEBSDK_INGRESS_POLICY` (from `set-svc-network-policy.sh`) |
| Worker | `agents-embed-web-sdk` (`packages/web-sdk-edge`, serves `/embed/` and `/sdk.js` as static assets) |
| Edge deploy | `deploy-edge.sh --hybrid` or `--privatelink` |
| Node edge image | `apps/web-sdk/edge.Dockerfile` |
| Env file | `apps/web-sdk/.env` |

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/web-sdk/.env`, set `NETWORK_MODE=privatelink` (or `hybrid`) and `SPCS_VPC_SERVICE_ID=<service id>`.
3. Run `bash apps/web-sdk/scripts/validate-env.sh`. It fails while `SPCS_VPC_SERVICE_ID` is empty or a `REPLACE_*` placeholder.
4. Run `set-edge-secrets.sh --privatelink` (or `--hybrid`), then `deploy-edge.sh` with the same flag. Both write to the
   wrangler `privatelink` env. That env carries the same static assets as the public one, so `/embed/` and `/sdk.js` are unchanged.
5. Run the read-only `smoke-test.sh` and `validate-env.sh --live`. Then chat from an embedding page.

`deploy-edge.sh` never edits `packages/web-sdk-edge/wrangler.jsonc`. Instead it:
- renders the VPC service id into a temporary `wrangler.deploy.tmp.json` next to it
- deploys with `--env privatelink --config wrangler.deploy.tmp.json`
- deletes the temp file on exit

The committed file keeps `REPLACE_WITH_VPC_SERVICE_ID`. If a run is killed and the temp file remains, delete it and do not
commit it.

**Hybrid differs from the shared guide.** In the shared guide, `hybrid` keeps the public ingress and leaves the edge unchanged.
The web SDK edge scripts deploy `hybrid` exactly like `privatelink`: Workers VPC binding, `SPCS_UPSTREAM=vpc`.
- To get the shared guide's `hybrid` (private Snowflake logins, public ingress), keep `NETWORK_MODE=public` for the edge
  scripts and apply the shared account-level steps by hand.
- `deploy-spcs.sh` does not read `NETWORK_MODE`. The service spec sets no `SNOWFLAKE_HOST_MODE` (so `account`) and no
  `executeAsCaller`, which is what both modes need.

The Worker fails closed. Without the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc`, every `/api/*` call returns
`500 {"error":"Edge misconfigured"}` ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/web-sdk/edge.Dockerfile`. Then follow
[the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the
[`web-sdk-deploy-edge-node`](../../skills/web-sdk-deploy-edge-node/SKILL.md) skill.

## Auth and the private path

Only the hop from the edge to the ingress is private. The embedding page and the user's browser stay public, and must reach:
- **the edge's origin:** a public Worker, or an internal Node edge on a network the users can reach
- **the JWKS or OIDC discovery URL:** in `embedder-jwt` with `WEB_SDK_JWT_JWKS_URL`, and in `oidc`. The edge fetches these over
  the public internet, so a private Node edge needs outbound https to them, or use `WEB_SDK_JWT_PUBLIC_KEY` instead.

Two more requirements:
- **Leave `SNOWFLAKE_HOST_MODE` unset (`account`).** `internal` fails with `395090` for forwarded user tokens
  ([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)).
- **The PAT user's policy must allow the edge's address**
  ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)).

In `embedder-jwt` and `oidc`, each mapped user's own network policy must also allow the path that the container's Snowflake
calls arrive on. Change a real person's policy only with their admin's approval. Never widen it to make a test pass.

## Troubleshooting

- Earlier symptoms (framing, sign-in, origin, bridge, write-back): [web-sdk-troubleshooting.md](web-sdk-troubleshooting.md).
- Shared private-path failures: PL1 to PL14 in [the shared guide](../private-connectivity.md).
- Failures specific to the web SDK: WSPL1 to WSPL4 below.

<a id="wspl1"></a>
### WSPL1. `SPCS_VPC_SERVICE_ID is unset or a placeholder`

**Symptom.** `deploy-edge.sh` stops with this message, or `validate-env.sh` reports
`SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=...`.

**Fix.** Set the real Workers VPC service id in `.env` ([W8](web-sdk-troubleshooting.md#w8)). Do not put it in `wrangler.jsonc`.

<a id="wspl2"></a>
### WSPL2. The edge works in public mode but fails after `--privatelink`

**Symptom.** `validate-env.sh --live` reports `Worker ... has no secret <KEY>`.

**Cause.** The secrets were pushed to the top-level env, not to `privatelink`.

**Fix.** Re-run `set-edge-secrets.sh --privatelink`, then `deploy-edge.sh --privatelink` ([W24](web-sdk-troubleshooting.md#w24)).

<a id="wspl3"></a>
### WSPL3. `/api/*` returns `Edge misconfigured` 500 after a privatelink deploy

**Cause.** The deploy ran without the VPC binding, for example a hand-run `wrangler deploy --env privatelink` against the
committed placeholder.

**Fix.** Deploy through `deploy-edge.sh --privatelink`. Then see
[PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink) and [W29](web-sdk-troubleshooting.md#w29).

<a id="wspl4"></a>
### WSPL4. `390422` on the Cortex hop after switching modes

**Cause.** The service user's policy still lists the public NAT range.

**Fix.** Re-run `set-svc-network-policy.sh` for `AGENTS_WEBSDK_SVC` with the new source: `--nat-cidr`, then `--apply`
(`--replace` drops the old entries). Then see [PL1](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink)
and [W19](web-sdk-troubleshooting.md#w19).
