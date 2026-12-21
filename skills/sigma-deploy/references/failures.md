# Sigma failure catalog

Customer-safe probes. Do not print secret values (presence only). After any `set-edge-secrets.sh`, run `deploy-edge.sh` (`secret put` alone leaves warm isolates). Source: [docs/sigma/sigma-install.md](../../../docs/sigma/sigma-install.md). Fuller write-ups by id: [docs/sigma/sigma-troubleshooting.md](../../../docs/sigma/sigma-troubleshooting.md). Worker: `agents-embed-sigma`; run Wrangler from `packages/sigma-edge`. Service: `AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA`, container `agents-sigma-app`.

## Plugin / platform

| Symptom | Cause / fix |
|---|---|
| Plugin blank or blocked in Sigma (SG15) | `frame-ancestors` does not allow the Sigma host, or the registered Production URL is not the edge URL. Check `SIGMA_FRAME_ANCESTORS` (an invalid value falls back to the default) and re-register |
| Plugin missing from the menu (SG16) | Not registered by an admin, or registered under another name. The user registers `snowflake-agents-dev`; never touch `snowflake-cowork` |
| Sign-in popup blocked (SG19) | User must allow popups for the edge origin; the popup opens from a user gesture. If popups and the `target=_blank` fallback both fail, stop and ask before changing the default auth mode |
| Workbook controls or columns missing (SG17) | Control name does not match (matching is case-insensitive) or the element is not bound to the plugin config |
| Write-back chip missing or rejected (SG14) | Default-deny: needs the admin ceiling (`SIGMA_ALLOW_WRITEBACK`) and the author setting. Only `setControl` / `clearControl` kinds are allowed unless `SIGMA_WRITEBACK_KINDS` says otherwise |
| Live specs skip (SG18) | Saved Sigma session missing or expired: the user re-runs `apps/sigma/e2e/save-session.sh` |
| Empty agent list (SG13) | Role lacks `USAGE` on the agent, or the signed-in user's role is not the one the integration pins (`OAUTH_ROLE`) |

## Edge

| Symptom | Cause / fix |
|---|---|
| `/api/*` 500 `Edge misconfigured` or Cloudflare 1101 (I17) | Empty or placeholder `SPCS_BASE`: `deploy-spcs.sh --create` saves it (else the `SHOW ENDPOINTS` `ingress_url` with `https://`), then `set-edge-secrets.sh` + `deploy-edge.sh --no-build` |
| `deploy-spcs.sh` refuses before the build (I18) | Missing secret (`fill-dev-secrets.sh`), `local-pat` (never rendered), or `--create` on an existing service (roll or `--respec`) |
| 500 `Proxy misconfigured: missing EDGE_SESSION_SECRET` (I-secret) | Secret absent on the Worker: `set-edge-secrets.sh`, then `deploy-edge.sh` |
| 401 `{"error":"Unauthorized"}` with no `code` (SG-session) | Missing or expired `X-Edge-Session`. `SIGMA_EDGE_SESSION` defaults to `required`, so a sessionless `/api/*` call is 401 before any credential is attached. `optional` is a legacy opt-in only. Service sessions are origin-bound and last 1 h |
| 403 `Forbidden origin` on `/session/service` or `/api/*` | No `Origin` or `Origin: null`. `/session/service` always refuses it. On `/api/*` an svc session with no `Origin` is 403, except a `Sec-Fetch-Site: same-origin` read, which gets 401 unless the session was minted for the edge origin |
| Sessionless calls still succeed after upgrading | `SIGMA_EDGE_SESSION=optional` is still set in `.env` or on the Worker. Remove it from `.env` and rerun `set-edge-secrets.sh`; with the key unset it writes `required` to the Worker |
| 404 on `/session/*` | No edge in front of the service (the SPCS ingress was hit directly). Production plugin builds do not fall back to direct mode on this 404; `VITE_SIGMA_ALLOW_DIRECT` is for dev and the harness only. Put the edge in front |
| 409 / 410 from `/session/oauth` | 409 pending (popup not finished), 410 unknown sid (expired or already redeemed) |
| 403 on `/api/*` | `Origin` is not the edge origin or `ALLOWED_ORIGIN`; localhost needs `SIGMA_ALLOW_LOCALHOST_ORIGIN=1` |
| Secrets on a different Worker (I14) | Worker name must be `agents-embed-sigma` (`EDGE_WORKER_NAME`); `npx wrangler secret list --name agents-embed-sigma` (names only) |
| `deploy-edge.sh --privatelink` refuses | `SPCS_VPC_SERVICE_ID` in `apps/sigma/.env` empty or `REPLACE_*` (SGPL1) |
| `set-edge-secrets.sh` / `deploy-edge.sh` dies "Worker missing" | Pass `--create` once; `pages.dev` hosts are rejected |
| 302 from SPCS ingress (SG11) | The PAT or session is not accepted: `SPCS_PAT` unset, expired, or role-restricted away from the service |
| 403 `Insufficient privileges` at ingress (SG12) | `AGENTS_SIGMA_SVC` lacks `ALL_ENDPOINTS_USAGE` on the service |
| 401 in service modes | `SIGMA_SHARED_SECRET` differs between edge and server, or is under 32 characters |

## Snowflake / SPCS

| Symptom | Cause / fix |
|---|---|
| Docker daemon down (I3) | `docker info >/dev/null 2>&1 && echo up \|\| echo down`; start Docker, re-run |
| Image push fails (I4) | Use `SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_SIGMA_APP_DB.PUBLIC` `repository_url` (no scheme) |
| PAT rejected or 26-character "secret" (I15) | `mint-svc-pat.sh --replace --apply` (saves `token_secret`, `ROLE_RESTRICTION = 'AGENTS_SIGMA_USER'`); check the user's network policy |
| Service owned by ACCOUNTADMIN (I-svc) | Recreate it as SYSADMIN. Never keep ACCOUNTADMIN ownership |
| `invalid_client` on sign-in (SG9) | The OAuth integration's network policy blocks the egress ranges, or `OAUTH_CLIENT_SECRET` / key mismatch. Attach a policy built from `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()` |
| `network_policy_blocked` from SPCS to Cortex (SG8) | Compute-pool NAT `/24` missing from `AGENTS_SIGMA_INGRESS_POLICY`: `set-svc-network-policy.sh` dry run, then `--apply` |
| `network_policy_blocked` after Entra sign-in (SG10) | `external-oauth` integration needs its own `NETWORK_POLICY`; also check `aud` v1/v2 (popup 401) and `ENTRA_EGRESS` |
| Cloudflare IP/Token not allowed (SG7) | The PAT user's policy lacks the Cloudflare ranges (public / hybrid) |
| `395090` | `SNOWFLAKE_HOST_MODE=internal`; keep `account` |
| `session:role-any` rejected | `OAUTH_ANY_ROLE_MODE=ENABLE` is missing, or set `OAUTH_ROLE` |
| Server refuses to start | `local-pat` / `pat` needs `ALLOW_INSECURE_AUTH_MODE=1`, and is refused when `NODE_ENV=production` or the bind is non-loopback. A `SNOWFLAKE_PAT` also needs `SIGMA_SHARED_SECRET` of 32 or more characters |
| Service not READY | `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA')`; then `SELECT SYSTEM$GET_SERVICE_LOGS('AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA',0,'agents-sigma-app',400)` |
| Container fails at start, CI green | Missing `COPY` of a shared package `src/` + `package.json` in `apps/sigma/Dockerfile`; CI builds the image, `check-docker-copy.py` checks it |

Never loosen a policy to make an error go away: no `0.0.0.0/0`, no private `10.x`, no edit to `ACCOUNT_VPN_POLICY_SE`.
