---
name: tableau-deploy-edge-node
version: "1.0"
description: >
  Builds, runs and verifies the self-hosted Node edge for Snowflake Agents for Tableau
  (apps/tableau/edge.Dockerfile), the alternative to the Cloudflare Worker when Tableau
  Server cannot reach a public Worker (NETWORK_MODE=privatelink). Use when the user asks
  to self-host the Tableau edge next to Tableau Server or debug that container failing
  to start.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Deploy the self-hosted Tableau Node edge

Canonical runbook: [docs/tableau/tableau-install.md § 5](../../docs/tableau/tableau-install.md#5-network-modes). Do not invent a second one.

The Cloudflare Worker + VPC path is the default for Tableau Cloud. This skill is Tableau Server / privatelink: the browser only talks to the internal Node edge, which proxies `/api/*` and `/oauth/*` to `privatelink_ingress_url`.

## Rules

- The env file holds `SPCS_PAT`, `TABLEAU_SHARED_SECRET` and `EDGE_SESSION_SECRET`. Keep it `0600`, never print or commit it, never run against the real `apps/tableau/.env` without the user's say.
- Confirm before `docker run`, `docker stop` or removing the volume. Do not prune Docker images without asking.
- Never run as root. Never print `SPCS_PAT`.
- Ingress to SPCS is `Authorization: Snowflake Token="<PAT>"`. Set `SPCS_BASE` to `https://<privatelink_ingress_url>` — never the public ingress in privatelink.
- The PAT user's network policy must allow the IP Snowflake sees from this edge. Over PrivateLink that is the edge's private or endpoint IP, not Cloudflare, so read `client_ip` from `LOGIN_HISTORY` instead of running `set-svc-network-policy.sh` (it adds Cloudflare ranges). Endpoint-ID network policies may not enforce (see [docs/tableau/tableau-install.md § 5](../../docs/tableau/tableau-install.md#5-network-modes)).
- `snowflake-oauth`: the container still redeems the code, so the security integration needs its own network policy for the SPCS egress, exactly as with the Worker. See [Network policies](../../docs/tableau/tableau-install.md#network-policies).
- `external-oauth`: Cortex with the Entra user token uses that **External OAuth integration's** `NETWORK_POLICY` (else the account policy) against SPCS NAT. The Node edge does not change the hop. Attach the ingress policy (T10). EAI still needs `ENTRA_EGRESS`.
- Network policy, integration, user and grant changes are account-level: show the SQL and rollback and wait for approval. Never edit the account policy.
- `TABLEAU_FRAME_ANCESTORS` / `ALLOWED_ORIGIN` must include the Tableau Server origin (not only `*.online.tableau.com`).

## Steps

1. Build from the repo root: `docker build -f apps/tableau/edge.Dockerfile -t agents-tableau-edge .`
2. Write the env file (`PUBLIC_ORIGIN` or equivalent host, `SPCS_BASE`, `SPCS_PAT`, `TABLEAU_SHARED_SECRET`, `EDGE_SESSION_SECRET`, `TABLEAU_EDGE_SESSION`, `ALLOWED_ORIGIN`, `TABLEAU_FRAME_ANCESTORS`). The edge refuses to start with `TABLEAU_EDGE_SESSION=required` and no `EDGE_SESSION_SECRET`. Reuse existing secret values when migrating from the Worker so sessions survive.
3. Run hardened, on an encrypted volume, TLS-terminating proxy in front. Point the `.trex` `source-location` at that internal HTTPS origin (`node packages/tableau/scripts/generate-trex.mjs https://<internal-host>`).
4. Verify: `/healthz` returns `{"ok":true}`, `/` serves the extension, unauthenticated `/api/agents` is 401 or 403, OAuth popup (if used) reaches `/oauth/start` on the same origin.

## Failures

| Symptom | Likely cause |
|---|---|
| `Missing required environment` | `SPCS_BASE` / `SPCS_PAT` unset (step 2) |
| `Refusing to run … as root` | `--user 0` was set |
| 403 `Forbidden origin` | Tableau Server origin not in `ALLOWED_ORIGIN` |
| 302 from upstream | Edge sending `Bearer` instead of `Snowflake Token=` |
| Extension blocked | `.trex` URL is the public Worker, not the internal host |
| `Incoming request with IP/Token … is not allowed` | PAT user's policy lacks the edge's IP as Snowflake sees it (`LOGIN_HISTORY`) |
| Sign-in popup `502 Token exchange failed`, log `invalid_client` | `snowflake-oauth`: no network policy on the security integration (T9) |
| Composer then 390422 after Entra | `external-oauth`: no `NETWORK_POLICY` on the External OAuth integration (T10) |
| Popup 401 `Token validation failed` | Entra `aud` / token version / missing `upn` on the resource app |
