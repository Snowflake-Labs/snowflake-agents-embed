# Power BI failure catalog

Customer-safe probes. Do not print secret values. After any `set-edge-secrets.sh`, run `deploy-edge.sh` (`secret put` alone leaves warm isolates). Source: [docs/powerbi/powerbi-install.md](../../../docs/powerbi/powerbi-install.md). Worker: `agents-embed-powerbi`; run Wrangler from `packages/powerbi-edge`.

## Visual / platform

| Symptom | Cause / fix |
|---|---|
| `acquireAADTokenService` fails or returns no token in an uploaded visual | Expected: AAD auth API does not work for private org-store visuals (only AppSource or debug mode; unsupported in embed, Report Server, Teams). Use `shared-secret`. Also check the tenant switch (off by default) |
| Visual shows a blocked-request error | Edge host missing from the `WebAccess` privilege: rebuild with `POWERBI_EDGE_URL` and re-upload |
| CORS failure | Preflight must allow `Origin: null` and header `X-Edge-Session`; run `smoke-test.sh` |
| History lost on reload | Expected: sandbox has no localStorage |
| 401 from `/token/exchange` | Token `azp` not in `ENTRA_ALLOWED_CLIENT_IDS`, wrong `ENTRA_AUDIENCE_URI`, or scope not `<visual_guid>_CV_ForPBI` |
| Old behavior after re-upload | Org-store visual not refreshed; remove and re-add the visual in the report |

## Edge

| Symptom | Cause / fix |
|---|---|
| `/api/*` 500 `Edge misconfigured` or Cloudflare 1101 | Empty or placeholder `SPCS_BASE`: `deploy-spcs.sh --no-build --update-env` writes the current ingress, then `set-edge-secrets.sh` + `deploy-edge.sh` |
| Secrets on a different Worker | Worker name must be `agents-embed-powerbi`; `npx wrangler secret list --name agents-embed-powerbi` (names only) |
| `deploy-edge.sh --privatelink` refuses | `service_id` is still `REPLACE_WITH_VPC_SERVICE_ID` |
| 401 on `/api/*` in shared-secret mode | `POWERBI_SHARED_SECRET` differs between the edge and the packaged visual (rebuild) or is under 32 chars |
| `set-edge-secrets.sh` / `deploy-edge.sh` dies "Worker missing" | Pass `--create` once |

## Snowflake / SPCS

| Symptom | Cause / fix |
|---|---|
| Docker daemon down | `docker info >/dev/null 2>&1 && echo up || echo down`; start Docker, re-run |
| Image push fails | Use `SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_POWERBI_DB.PUBLIC` `repository_url` (no scheme) |
| PAT rejected | Re-mint with `mint-svc-pat.sh --apply --replace` (sets `ROLE_RESTRICTION = 'AGENTS_POWERBI_USER'`, never prints the token), then `set-edge-secrets.sh` + `deploy-edge.sh`; check the policy with `set-svc-network-policy.sh` |
| `390422` / network-policy banner | The service user's policy lacks the Cloudflare ranges or the pool NAT `/24`: `set-svc-network-policy.sh --nat-cidr <cidr> --apply` ([docs/spcs-nat.md](../../../docs/spcs-nat.md)) |
| `deploy-spcs.sh` says "First install: deploy-spcs.sh --create" | The service does not exist yet; run `--create` (refuses an existing service) |
| Server refuses to start | `local-pat` / `pat` needs `ALLOW_INSECURE_AUTH_MODE=1`; refused when `NODE_ENV=production` or non-loopback bind otherwise |
| Service not READY | `SELECT SYSTEM$GET_SERVICE_STATUS('AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI')`; `SYSTEM$GET_SERVICE_LOGS` |
| Container fails at start, CI green | Missing `COPY` of a shared package `src/` + `package.json` in the Dockerfile |
