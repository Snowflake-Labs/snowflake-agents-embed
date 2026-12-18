# ServiceNow e2e

Separate from `npm test`. PR CI runs `harness` and `edge-local` (`npm run e2e:servicenow:pr`). Everything else is live
and on demand: it touches Snowflake, Cloudflare and the ServiceNow instance, so ask before running it.

| Project | Needs | What it covers |
|---|---|---|
| `harness` | `npm run build:servicenow:harness` | The real SPA build under `/embed/` in a fake bridge page (`harness/fakeBridgePage.ts`), all `/session` and `/api` mocked: JWT and service mints with the parent origin, record context preamble, bridge pinning, theme, `servicenow-action` fences (navigation auto-applies; writes wait for Confirm; ceiling and allowlist refusals). |
| `edge-local` | nothing | The real Node edge (`packages/servicenow-edge/src/node/server.ts`) in front of a stub SPCS: `frame-ancestors`, `/session/info`, the same-origin and parent-origin gates, `/session/service` and `/session/jwt` (a locally signed RS256 JWT, replayed `jti` refused), credential custody, boot refusals. |
| `setup` | `.env.test` users | `/login.do` as `SN_AGENT_USER`, `SN_EMPLOYEE_USER` and `SN_NOACCESS_USER`, saved to `.auth/<user>.json`. |
| `features` | a deployed stack, `setup` | The shared F1-F10 suite (`e2e/shared/features.ts`) on the deployed bridge page `x_<scope>_chat.do` (host adapter `e2e/shared/hosts/servicenow.ts`). F9 is n/a in service modes. |
| `features-local-pat` | `E2E_SERVICENOW_LOCAL=1`, a real `SNOWFLAKE_PAT` | Same suite with `servicenow-server` in `local-pat` and the SPA on Vite behind a fake bridge page. No ServiceNow, but it calls Snowflake. |
| `live` | a deployed stack, `setup` | `live/workspace-live` (record context reaches the real agent; chart, table, citations), `live/portal-live`, `live/writeback-live` (every kind, asserted through the Table API), `live/negative-live` (ceiling, role, ACL with audit row, parent allowlist, JWT replay), `live/auth-live` (the run mode's mint). |

## Keys

`apps/servicenow/.env.test` (gitignored; template `.env.test.example`):

- `SN_INSTANCE_URL`: `https://<instance>.service-now.com`.
- `SN_AGENT_USER` / `SN_AGENT_PASSWORD`: itil plus the app's `x_<scope>.user` role.
- `SN_EMPLOYEE_USER` / `SN_EMPLOYEE_PASSWORD`: `snc_internal` plus `x_<scope>.user`, no incident write access.
- `SN_NOACCESS_USER` / `SN_NOACCESS_PASSWORD`: no app role.
- `SN_OAUTH_CLIENT_ID` / `SN_OAUTH_CLIENT_SECRET`: the scripts' client-credentials OAuth client. The live specs use it
  to create fixture incidents and to read what a write-back changed.
- Optional: `SN_INCIDENT_SYS_ID` (reuse one incident instead of creating one per run), `SN_PORTAL_PAGE_URL` (a portal
  page hosting the "Snowflake Agents Chat" widget), `SNOWFLAKE_E2E_USER` / `SNOWFLAKE_E2E_PASSWORD` (the
  `snowflake-oauth` popup sign-in), `DEFAULT_AGENT_FQN`.

`SERVICENOW_SCOPE` and `SERVICENOW_EDGE_URL` come from the run overlay `.env.e2e.<mode>[-<run>]`.

The live write-back specs need the instance ceiling that `deploy-sn.sh --e2e-users` sets: `allow_writeback=true`,
every kind on `writeback_kinds`, `updatable_fields={"incident":["priority"]}` and `create_tables=incident_task`.
They script the agent's reply at the edge origin (a fixed `servicenow-action` fence) so every kind is exercised
deterministically through the real SPA, bridge page, Scripted REST API and `GlideRecordSecure`.

## Run

```bash
npm run build:servicenow:harness
npm run e2e:servicenow:pr                                   # harness + edge-local, offline
npx playwright test -c apps/servicenow/e2e/playwright.config.ts --project=setup --project=live   # live, ask first
```

A new PDI forces a password change on each user's first sign-in (`login_cpw.do`), which fails `setup`. Sign in once as
each user in a browser, or let `deploy-sn.sh --e2e-users` create them without `password_needs_reset`.

## Docs capture

`docs-capture.spec.ts` writes the screenshots and GIF in `docs/servicenow/images/`. Prerequisites: a deployed stack with the scoped
app (it installs the SOW **Snowflake Agents** tab and the Employee Center page `sfagents_chat`), the e2e users and their Snowflake
users, and `.env.test` (it signs in fresh with `SN_AGENT_*`, `SN_EMPLOYEE_*` and `SN_ADMIN_*`). Run from the repo root:

```bash
npm run build:servicenow:harness
npx playwright test -c apps/servicenow/e2e/playwright.capture.config.ts --project=errors   # harness, no instance
npx playwright test -c apps/servicenow/e2e/playwright.capture.config.ts --project=live     # the PDI
bash scripts/docs/video-to-gif.sh apps/servicenow/e2e/.state/video/<file>.webm docs/servicenow/images/servicenow-writeback.gif \
  --start <s> --end <e> --speed 1.5 --width 1200
```

- `errors` routes the edge in the harness, so each troubleshooting state is deterministic.
- `live` shoots the chat where users meet it: the Snowflake Agents tab on SOW incident INC0000060 (demo data, read-only shots) and
  on a fresh incident for the work note (scripted agent reply, real write, incident deleted afterwards), Employee Center as the
  employee, and the action log and properties as admin.
- The edge host, instance host, vendor prefix and Snowflake account URL are replaced with the docs placeholders before each shot,
  including when a list cell truncates them. The chat's history sidebar is collapsed.
- `.state/gif-marks.json` holds wall-clock marks; the video runs about 2-3 s behind them, so check frames near the marks before
  cutting (`ffmpeg -ss <t> -i <webm> -frames:v 1 out.png`). Review every image before committing.

## Deploy-use-teardown cycle

`run-cycle.sh <mode> [--run ID]` deploys a separate stack (names from `apps/servicenow/scripts/lib/e2e-names.sh`), installs
the scoped app with e2e users, runs the smoke test, the ATF suite and the live project, and with `--teardown` removes it
again. Modes: `external-oauth`, `snowflake-oauth`, `keypair-service`, `pat`.

1. Create the overlay `apps/servicenow/.env.e2e.<mode>[-<id>]` (gitignored): copy `apps/servicenow/.env` and set
   `EDGE_WORKER_NAME` (the run Worker; `run-cycle.sh <mode> --dry-run` prints it), `SERVICENOW_EDGE_URL` (that Worker's
   URL), `SPCS_BASE` (the run service's ingress) and `SERVICENOW_AUTH_MODE=<mode>`.
2. `bash apps/servicenow/e2e/run-cycle.sh <mode> --dry-run` prints the plan; add `--yes` to run it and `--teardown` to
   remove the stack afterwards.

The cycle first checks the PDI is awake. A hibernating PDI can only be woken from developer.servicenow.com
(Manage instance). Keep it from being reclaimed with `apps/servicenow/scripts/pdi-keepalive.sh`.
