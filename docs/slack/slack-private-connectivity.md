# Slack private connectivity (optional)

Slack deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes,
prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete
[slack-install.md](slack-install.md) first.

> **Validation status.** Untested. Slack reuses the edge core and Workers VPC binding validated for Teams, but no Slack install
> has been run with `hybrid` or `privatelink`. Only the service user's policy is scripted (`set-svc-network-policy.sh`); apply
> the shared account-level SQL by hand, after reviewing its rollback.

## Slack names

| Object | Name |
|---|---|
| Database / pool | `AGENTS_SLACK_APP_DB`, `AGENTS_SLACK_APP_POOL` |
| Service | `AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK` (container `agents-slack-app`) |
| Service user (owns `SPCS_PAT`) | `AGENTS_SLACK_SVC` |
| PAT user's policy | `AGENTS_SLACK_INGRESS_POLICY` (from `set-svc-network-policy.sh`) |
| Worker | `agents-embed-slack` (`packages/slack-edge`, serves the SPA) |
| Edge deploy | `NETWORK_MODE=hybrid` or `privatelink`, or `deploy-edge.sh --privatelink` |
| Node edge image | `apps/slack/edge.Dockerfile` |
| Env file | `apps/slack/.env` |

The shared SQL uses `AGENTS_TEAMS_*` names. Substitute these.

## Deploy

1. Complete the tunnel and VPC service steps in [the shared guide](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).
2. In `apps/slack/.env` set `NETWORK_MODE=privatelink` (or `hybrid`), `SPCS_VPC_SERVICE_ID=<service id>` and
   `SLACK_KV_NAMESPACE_ID` (every mode needs the KV namespace).
3. `bash apps/slack/scripts/validate-env.sh`. It fails while `SPCS_VPC_SERVICE_ID` is empty or a `REPLACE_*` placeholder.
4. `bash apps/slack/scripts/set-edge-secrets.sh`, then `bash apps/slack/scripts/deploy-edge.sh`. Both read `NETWORK_MODE`;
   outside `public` they write to the wrangler `privatelink` env. `set-edge-secrets.sh` has no mode flag, so set
   `NETWORK_MODE` before you run it.
5. Run the read-only `smoke-test.sh` and `validate-env.sh --live`, then DM the app.

`deploy-edge.sh` never edits `packages/slack-edge/wrangler.jsonc`. It renders `SLACK_KV_NAMESPACE_ID` and the VPC service id into
a temporary `wrangler.deploy.tmp.json` next to it, deploys with `--env privatelink --config wrangler.deploy.tmp.json`, and
deletes the file on exit. The committed file keeps `REPLACE_WITH_VPC_SERVICE_ID`; if a run is killed and the temp file remains,
delete it and do not commit it.

**Hybrid differs from the shared guide.** The shared guide's `hybrid` keeps the public ingress and leaves the edge unchanged. The
Slack edge scripts deploy `hybrid` exactly like `privatelink` (Workers VPC binding, `SPCS_UPSTREAM=vpc`); there is no
`--hybrid` flag. For the shared guide's `hybrid` (private Snowflake logins, public ingress), keep `NETWORK_MODE=public` for the
edge scripts and apply the shared account-level steps by hand. The Slack service spec sets `SNOWFLAKE_HOST_MODE: account` and
no `executeAsCaller`, and `deploy-spcs.sh` does not read `NETWORK_MODE`, which is what both modes need.

The Worker fails closed: without the `SPCS_VPC` binding or `SPCS_UPSTREAM=vpc` every forwarded call, webhooks included, returns
`500 {"error":"Edge misconfigured"}` ([PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink)).

For a self-hosted Node edge, build `apps/slack/edge.Dockerfile` and follow
[the shared Node edge section](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge) and the
[`slack-deploy-edge-node`](../../skills/slack-deploy-edge-node/SKILL.md) skill.

## Slack and the private path

Only the edge to ingress hop is private. Two other paths stay public:

- **Slack to the edge.** Events, interactivity and the slash command are webhooks from Slack's servers. The edge's
  `/api/slack/*` paths must be reachable from the internet in every mode: a public Worker, or a Node edge behind a public
  load balancer. The edge checks the Slack signature (and the server checks it again) in every mode.
- **The browser to the edge.** The web SPA and the account-link pages (`/link/*`, Sign in with Slack) load in users' browsers.

The SPCS service itself reaches `slack.com` through the `SLACK_EGRESS` rule, so the container still needs that egress.

Leave `SNOWFLAKE_HOST_MODE` at `account`; `internal` fails with `395090` for forwarded user tokens
([PL8](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal)). The PAT user's policy must allow the edge's
address ([PL3](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403)).

In `snowflake-oauth` and `external-oauth`, each user's own network policy must also allow the path the container's Snowflake
calls arrive on. Change a real person's policy only with their admin's approval; never widen it to make a test pass.

## Troubleshooting

Earlier symptoms (install, sign-in, runtime, write-back): [slack-troubleshooting.md](slack-troubleshooting.md). Shared
private-path failures: PL1 to PL14. The Slack-specific ones:

<a id="slpl1"></a>
### SLPL1. `SPCS_VPC_SERVICE_ID is unset or a placeholder`

`deploy-edge.sh` stops with `SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=...`, or
`validate-env.sh` flags it. Set the real Workers VPC service id in `.env`. Do not put it in `wrangler.jsonc`.

<a id="slpl2"></a>
### SLPL2. The edge works in public mode, fails after switching to `privatelink`

The Worker's secrets were pushed to the top-level env, not to `privatelink`, so the edge boots without
`SLACK_SIGNING_SECRET`, `SLACK_SHARED_SECRET` or `SLACK_TEAM_ID`. Set `NETWORK_MODE` in `.env`, re-run `set-edge-secrets.sh`,
then `deploy-edge.sh`. `deploy-edge.sh --privatelink` alone overrides the deploy, not the secrets.

<a id="slpl3"></a>
### SLPL3. Webhooks and `/api/*` return `Edge misconfigured` 500 after a privatelink deploy

The deploy ran without the VPC binding (for example a hand-run `wrangler deploy --env privatelink` against the committed
placeholder). Slack shows the request URL as failing and retries. Deploy through `deploy-edge.sh`, then see
[PL6](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink).

<a id="slpl4"></a>
### SLPL4. `390422` on the Cortex hop after switching modes

The service user's policy still lists the public NAT range. Re-run `set-svc-network-policy.sh` for `AGENTS_SLACK_SVC` with the
new source (`--nat-cidr`, then `--apply`), and see
[PL1](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink).
