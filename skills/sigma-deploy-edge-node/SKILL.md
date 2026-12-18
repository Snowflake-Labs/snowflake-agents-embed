---
name: sigma-deploy-edge-node
version: "1.0"
description: >
  Builds and runs the self-hosted Node edge for the Sigma plugin host (no Cloudflare) behind
  a TLS-terminating proxy. Use when the user wants the Sigma edge on their own infrastructure.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Self-hosted Node edge for Sigma

The Node edge is the same core as the Worker (`packages/sigma-edge/src/node/`), packaged by `apps/sigma/edge.Dockerfile`. It serves the SPA, proxies `/api/*` to SPCS with the service PAT, mints edge sessions, reserves `/oauth`, serves `/healthz`, and keeps no state (no SQLite). Complete the SPCS service first with [sigma-deploy](../sigma-deploy/SKILL.md). Runbook: [docs/sigma/sigma-install.md](../../docs/sigma/sigma-install.md). Private networking: [docs/sigma/sigma-private-connectivity.md](../../docs/sigma/sigma-private-connectivity.md).

## Hard rules

- Live deploy touches shared Snowflake and Sigma and your hosting. Ask first.
- The user does every Sigma step (plugin registration, workbook, `save-session.sh`). Never modify Sigma.
- Never print `SPCS_PAT`, `SIGMA_SHARED_SECRET` or `EDGE_SESSION_SECRET`. Check presence only. Keep the env file out of git and `chmod 600`.
- Sigma frames the edge over https, so it must sit behind a TLS-terminating proxy. Never allowlist `0.0.0.0/0` or a private `10.x` in Snowflake.
- The container runs as `node`, not root. Do not override `--user`.

## Build

```
docker build -f apps/sigma/edge.Dockerfile --build-arg VITE_SIGMA_AUTH_MODE=<mode> -t agents-sigma-edge .
```

`<mode>` must match the edge's `SIGMA_AUTH_MODE` (`snowflake-oauth` by default). Build from the repo root.

## Env file

Required:

| Key | Value |
|---|---|
| `PUBLIC_ORIGIN` | Bare https origin users reach, for example `https://sigma-edge.example.com`. Also the plugin Production URL |
| `SPCS_BASE` | SPCS ingress URL with `https://` |
| `SPCS_PAT` | Service PAT (minted with `ROLE_RESTRICTION`) |

Optional: `PORT` (default 8080), `HOST`, `TRUSTED_PROXY_HOPS` (0 to 10, number of proxies in front), `ALLOWED_ORIGIN`, `SIGMA_ALLOW_LOCALHOST_ORIGIN`, `SIGMA_FRAME_ANCESTORS`, `SIGMA_AUTH_MODE`, `SIGMA_SHARED_SECRET` (service modes, 32 or more characters), `SIGMA_EDGE_SESSION` (`required` by default; `optional` is a legacy opt-in that accepts sessionless `/api` calls), `SIGMA_DIST_ROOT` / `TAB_DIST_ROOT`.

`EDGE_SESSION_SECRET` (32 or more characters) is effectively required: with the default `SIGMA_EDGE_SESSION=required`, the edge refuses to start without it. Reuse the Worker's value when migrating so that sessions survive.

Set `OAUTH_REDIRECT_URI` on the server to `<PUBLIC_ORIGIN>/oauth/callback`.

## Run (hardened)

```
docker run -d --name agents-sigma-edge --env-file ./edge.env \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:8080:8080 agents-sigma-edge
```

Point the TLS proxy at `127.0.0.1:8080`, set `TRUSTED_PROXY_HOPS` to the number of proxies, and pass `X-Forwarded-For` / `X-Forwarded-Proto`.

## Verify

```
curl -fsS https://<PUBLIC_ORIGIN host>/healthz
SIGMA_EDGE_URL=https://<PUBLIC_ORIGIN host> bash apps/sigma/scripts/smoke-test.sh
```

Then register the edge URL in Sigma (the user does this) and chat from the workbook. The service network policy must allow the host's egress address on the PAT user's policy.

## Failures

| Symptom | Cause / fix |
|---|---|
| `Missing required environment` at start | `PUBLIC_ORIGIN`, `SPCS_BASE` or `SPCS_PAT` unset in the env file |
| `PUBLIC_ORIGIN must be https` | Use a bare https origin, no path or trailing slash |
| `SIGMA_EDGE_SESSION=required needs EDGE_SESSION_SECRET` | `required` is the default. Set a secret of 32 or more characters, such as `openssl rand -base64 48`. Do not switch to `optional` to get past this |
| `/api/*` 401 for every call | No `X-Edge-Session`: the SPA did not reach `/session/*`, or `PUBLIC_ORIGIN` does not match the URL registered in Sigma |
| 403 `Forbidden origin` | No `Origin` or `Origin: null`. The proxy may be stripping `Origin`; pass it through unchanged |
| Refuses to run as root | Do not pass `--user 0`; the image runs as `node` |
| 302 from upstream | `SPCS_BASE` is wrong, or the PAT is not accepted by the ingress. Re-copy `ingress_url` and check the PAT user's policy |
| Wrong client IP or origin checks fail | `TRUSTED_PROXY_HOPS` does not match the number of proxies |
| Plugin blank in Sigma | Proxy not terminating TLS, or `frame-ancestors` overridden incorrectly (`SIGMA_FRAME_ANCESTORS`) |

More: [references in sigma-deploy](../sigma-deploy/references/failures.md).

## Tear down

Stop and remove the container (it keeps no state). Snowflake objects: [sigma-teardown](../sigma-teardown/SKILL.md).
