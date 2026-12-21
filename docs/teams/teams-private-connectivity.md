# Teams private connectivity (optional)

Teams deltas on top of the shared guide. Read [../private-connectivity.md](../private-connectivity.md) for modes, prerequisites, network SQL, private DNS, the Workers VPC and Node edges, failures PL1 to PL14, and teardown. Complete [teams-install.md](teams-install.md) first.

> **Validation status.** Same as the [shared guide](../private-connectivity.md): the `privatelink` edge path (Bot Connector to Worker to Workers VPC to `cloudflared` to private ingress to container) works on AWS, Azure and GCP. `SNOWFLAKE_HOST_MODE=internal` (`395090`, [PL8](#pl8-395090-with-snowflake_host_modeinternal)) and the PAT user's endpoint-ID policy ([PL9](#pl9-the-pat-still-works-from-the-internet)) do not work as designed. The Native App path and the Node edge are untested.

## Teams names

| Object | Name |
|---|---|
| Database / pool / service | `AGENTS_TEAMS_APP_DB`, `AGENTS_TEAMS_APP_POOL`, `AGENTS_TEAMS_SVC` (service user) |
| Network objects | `AGENTS_TEAMS_NETWORK.RULES`, `AGENTS_TEAMS_POOL_RULE`, `AGENTS_TEAMS_POOL_POLICY`, `AGENTS_TEAMS_PL_INGRESS_RULE`, `AGENTS_TEAMS_PL_INGRESS_POLICY` |
| Public-mode policies | `AGENTS_TEAMS_INGRESS_POLICY` (T7, Cloudflare IPs on the PAT user), `AGENTS_TEAMS_SPCS_POLICY` (T8, NAT `/24` on the integration) |
| OAuth integration | `CORTEX_TEAMS_OAUTH` |
| Worker | `agents-embed-teams` (`packages/teams-edge`) |

## Policies by mode

| Mode | PAT user | `CORTEX_TEAMS_OAUTH` |
|---|---|---|
| `public` | [T7](teams-troubleshooting.md#t7-cloudflare-ip-is-not-allowed-to-access-snowflake): Cloudflare IPs | [T8](teams-troubleshooting.md#t8-account-network-policy-blocks-the-spcs-to-cortex-call): NAT `/24` if needed |
| `hybrid` | T7 kept | `account` host mode: keep T8. `internal` (not recommended): `COMPUTE_POOL` rule via `AGENTS_TEAMS_POOL_POLICY` |
| `privatelink` | `AGENTS_TEAMS_PL_INGRESS_POLICY` (does not currently refuse internet use, PL9); T7 policy still the working control | Same as hybrid |

## Bot Connector and the edge

- The Teams client, Entra and the Bot Connector are always public. The personal tab and the bot's messaging endpoint stay on the public edge host (`TAB_BASE_HOST`).
- In `privatelink` the Worker verifies the Bot Connector JWT itself before it relays to the private ingress. The container verifies it again. `BOT_APP_ID` is therefore required: `set-edge-secrets.sh` must run with it set, or `/api/bot/messages` returns `500 {"error":"Proxy misconfigured"}` ([PL6](#pl6-edge-misconfigured-500-in-privatelink)).
- The Node edge always verifies the Bot Connector JWT, so `BOT_APP_ID` is required there too.
- Deploy with `bash apps/teams/scripts/deploy-tab.sh --privatelink` after `set-edge-secrets.sh`. Never pass `--env privatelink` to `wrangler tail` or `secret` commands ([Seeing the actual edge Worker error](teams-troubleshooting.md#seeing-the-actual-edge-worker-error)).
- Verify: the edge probe ([teams-install.md § 7](teams-install.md#7-verify)) returns `401`, a tab chat streams, and a bot message gets a reply.
- Node edge cutover: follow [teams-install.md Appendix A](teams-install.md#appendix-a-pages-to-worker-cutover) (Entra identifier URI, manifest, bot endpoint, `ROLL_SERVER_SERVICE` for CORS), skipping the Cloudflare steps. Start from the Self-hosted Node edge section of `apps/teams/.env.example`.

## Native App

Pick the mode on wizard tab 8 ([Tab 8: Network](teams-native-app.md#b3-streamlit)). It runs the same detection and generates the same SQL as the shared guide, and `CONFIG.SET_NETWORK_MODE` maps `hybrid` and `privatelink` to `service_spec_private.yml` (`internal`), which has the `395090` problem. **Create Service** or **Roll service** on tab 9 applies it. This is the least tested path: a Native App may reject the spec's `capabilities` block. If **Create Service** fails on it, stay on `public` and report the error. To go back, pick **public** on tab 8 and **Roll service** on tab 9.

## Teams-specific teardown

On top of the shared teardown: point the Bot Service messaging endpoint back at the production Worker or Pages URL, restore `apps/teams/.env` (including `BOT_LINKS_KV_ID`), remove the test Entra identifier URI (`az ad app update --identifier-uris` replaces the whole set), delete the throwaway Azure Bot and its Entra app (check the app ID is not the live bot's), and remove the sideloaded test app. For a throwaway e2e run stack use `apps/teams/scripts/teardown.sh <run>` and the [teams-teardown](../../skills/teams-teardown/SKILL.md) skill.

## Skills

[`teams-deploy`](../../skills/teams-deploy/SKILL.md) (Path A and B install and troubleshooting) and [`teams-deploy-edge-node`](../../skills/teams-deploy-edge-node/SKILL.md) (self-hosted Node edge).

## Section index

These headings keep the old anchors working. Each content section now lives in the shared guide.

## 7.1 Modes

Moved: [7.1 Modes](../private-connectivity.md#71-modes).

## 7.2 Prerequisites

Moved: [7.2 Prerequisites](../private-connectivity.md#72-prerequisites).

## 7.3 Path A (standalone SPCS)

Moved: [7.3 Path A (standalone SPCS)](../private-connectivity.md#73-path-a-standalone-spcs).

## 7.4 Network SQL (ACCOUNTADMIN)

Moved: [7.4 Network SQL (ACCOUNTADMIN)](../private-connectivity.md#74-network-sql-accountadmin).

## 7.5 Private DNS

Moved: [7.5 Private DNS](../private-connectivity.md#75-private-dns).

## 7.6 Edge in privatelink: Workers VPC

Moved: [7.6 Edge in privatelink: Workers VPC](../private-connectivity.md#76-edge-in-privatelink-workers-vpc).

## 7.6a Edge in privatelink: self-hosted Node edge

Moved: [7.6a Edge in privatelink: self-hosted Node edge](../private-connectivity.md#76a-edge-in-privatelink-self-hosted-node-edge).

## 7.7 Private connectivity failures

Moved: [7.7 Private connectivity failures](../private-connectivity.md#77-private-connectivity-failures).

### PL1. `390422` after switching to hybrid or privatelink

Moved: [PL1. `390422` after switching to hybrid or privatelink](../private-connectivity.md#pl1-390422-after-switching-to-hybrid-or-privatelink).

### PL2. `NXDOMAIN` for a privatelink host

Moved: [PL2. `NXDOMAIN` for a privatelink host](../private-connectivity.md#pl2-nxdomain-for-a-privatelink-host).

### PL3. The private ingress rejects the edge (401 or 403)

Moved: [PL3. The private ingress rejects the edge (401 or 403)](../private-connectivity.md#pl3-the-private-ingress-rejects-the-edge-401-or-403).

### PL4. Northstar host: audience or certificate mismatch

Moved: [PL4. Northstar host: audience or certificate mismatch](../private-connectivity.md#pl4-northstar-host-audience-or-certificate-mismatch).

### PL5. cloudflared cannot connect (UDP 7844)

Moved: [PL5. cloudflared cannot connect (UDP 7844)](../private-connectivity.md#pl5-cloudflared-cannot-connect-udp-7844).

### PL6. `Edge misconfigured` 500 in privatelink

Moved: [PL6. `Edge misconfigured` 500 in privatelink](../private-connectivity.md#pl6-edge-misconfigured-500-in-privatelink).

### PL7. The Node edge will not start, or the link store is locked

Moved: [PL7. The Node edge will not start, or the link store is locked](../private-connectivity.md#pl7-the-node-edge-will-not-start-or-the-link-store-is-locked).

### PL8. `395090` with `SNOWFLAKE_HOST_MODE=internal`

Moved: [PL8. `395090` with `SNOWFLAKE_HOST_MODE=internal`](../private-connectivity.md#pl8-395090-with-snowflake_host_modeinternal).

### PL9. The PAT still works from the internet

Moved: [PL9. The PAT still works from the internet](../private-connectivity.md#pl9-the-pat-still-works-from-the-internet).

### PL10. `thread_not_found` 404 after enforcing

Moved: [PL10. `thread_not_found` 404 after enforcing](../private-connectivity.md#pl10-thread_not_found-404-after-enforcing).

### PL11. Account network policy blocks the container's egress (`account` host mode)

Moved: [PL11. Account network policy blocks the container's egress (`account` host mode)](../private-connectivity.md#pl11-account-network-policy-blocks-the-containers-egress-account-host-mode).

### PL12. The agent selector is empty although agents exist

Moved: [PL12. The agent selector is empty although agents exist](../private-connectivity.md#pl12-the-agent-selector-is-empty-although-agents-exist).

### PL13. The default agent needs a warehouse the account does not have

Moved: [PL13. The default agent needs a warehouse the account does not have](../private-connectivity.md#pl13-the-default-agent-needs-a-warehouse-the-account-does-not-have).

### PL14. GCP Secret Manager IAM denied for the tunnel VM

Moved: [PL14. GCP Secret Manager IAM denied for the tunnel VM](../private-connectivity.md#pl14-gcp-secret-manager-iam-denied-for-the-tunnel-vm).

### Other things seen on a new or trial account

Moved: [Other things seen on a new or trial account](../private-connectivity.md#other-things-seen-on-a-new-or-trial-account).

## 7.8 Tear down private connectivity

Moved: [7.8 Tear down private connectivity](../private-connectivity.md#78-tear-down-private-connectivity).
