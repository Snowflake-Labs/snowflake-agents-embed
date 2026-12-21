# Jira private connectivity (optional)

Jira deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes, prerequisites,
network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete
[jira-install.md](jira-install.md) first.

> **Validation status.** Untested. Jira reuses the edge core and Workers VPC binding validated for Teams, but no Jira install has
> been run with `hybrid` or `privatelink`. Only the service user's policy is scripted (`set-svc-network-policy.sh`); apply the
> shared account-level SQL by hand, after reviewing its rollback.

## Jira names

| Object | Name |
|---|---|
| Database / pool | `AGENTS_JIRA_APP_DB`, `AGENTS_JIRA_APP_POOL` |
| Service | `AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA` (container `agents-jira-app`) |
| Service user (owns `SPCS_PAT`) | `AGENTS_JIRA_SVC` |
| PAT user's policy | `AGENTS_JIRA_INGRESS_POLICY` (from `set-svc-network-policy.sh`) |
| Worker | `agents-embed-jira` (`packages/jira-edge`, no static assets) |
| Edge deploy | `deploy-edge.sh --hybrid` or `--privatelink` |
| Node edge image | `apps/jira/edge.Dockerfile` |
| Env file | `apps/jira/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these.

## The edge stays public

Forge calls the edge from Atlassian's servers (`invokeRemote` for `/session/forge`, and comment triggers on `/api/jira/events`), and
users' browsers call it directly for the chat stream. An internal-only edge works for neither, so in every mode the edge has a
public https URL, the one in the Forge manifest (`JIRA_EDGE_URL`). Only the edge to SPCS ingress hop can be private.

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/jira/.env` set `NETWORK_MODE=privatelink` (or `hybrid`) and `SPCS_VPC_SERVICE_ID=<service id>`.
3. `bash apps/jira/scripts/validate-env.sh`. It fails while `SPCS_VPC_SERVICE_ID` is empty or a `REPLACE_*` placeholder.
4. `set-edge-secrets.sh --privatelink` (or `--hybrid`), then `deploy-edge.sh` with the same flag.
5. Run the read-only `smoke-test.sh` and `validate-env.sh --live`, then chat from an issue.

`deploy-edge.sh` never edits `packages/jira-edge/wrangler.jsonc`. It renders the VPC service id into a temporary config next to it
and deletes it on exit. The Worker fails closed: without the `SPCS_VPC` binding every `/api/*` call returns
`500 {"error":"Edge misconfigured"}` ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/jira/edge.Dockerfile`, publish it on a public https URL Forge can reach, and follow
[the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the
[`jira-deploy-edge-node`](../../skills/jira-deploy-edge-node/SKILL.md) skill.

## Auth and the private path

Leave `SNOWFLAKE_HOST_MODE` unset (`account`); `internal` fails with `395090` for forwarded user tokens
([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)). The PAT user's policy must allow the edge's address
([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)). In `external-oauth`, each user's own network
policy must also allow the path the container's Snowflake calls arrive on. Change a real person's policy only with their admin's
approval.

The container's egress to Jira (the bot's replies) goes through `AGENTS_JIRA_EAI` to `api.atlassian.com:443` in every mode.

## Troubleshooting

Earlier symptoms: [jira-troubleshooting.md](jira-troubleshooting.md). Shared private-path failures: PL1 to PL14. Jira-specific:

<a id="jpl1"></a>
### JPL1. The panel works, the bot never replies, after moving the edge

Forge still calls the old URL. The manifest's remote is rendered from `JIRA_EDGE_URL`: update it, then `deploy-forge.sh --deploy`.

<a id="jpl2"></a>
### JPL2. `/api/*` returns `Edge misconfigured` 500 after a privatelink deploy

The deploy ran without the VPC binding. Deploy through `deploy-edge.sh --privatelink`, then see
[PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink).
