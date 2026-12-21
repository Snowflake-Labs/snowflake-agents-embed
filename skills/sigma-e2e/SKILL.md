---
name: sigma-e2e
version: "1.0"
description: >
  Runs the Sigma plugin host end-to-end suites: the offline PR harness, the live workbook
  projects, the auth-mode matrix, the deploy -> use -> teardown cycle and the docs screenshot
  capture. Use when the user asks to test, e2e, smoke or screenshot the Sigma plugin.
user-invocable: true
allowed-tools:
  - read
  - bash
  - grep
  - glob
---

# Sigma end-to-end tests

Runners live in `apps/sigma/e2e/`. Config: `apps/sigma/e2e/playwright.config.ts`. Results and `summary.md` (feature x mode scorecard) go to `apps/sigma/e2e/results/`. Deploy first with [sigma-deploy](../sigma-deploy/SKILL.md).

## Hard rules

- `pr` is offline and safe to run any time. Everything else (`local`, `live`, `matrix`, `run-cycle.sh`, docs capture) touches shared Snowflake, and some of it touches Cloudflare and Sigma. Ask first, and say which of the three you are about to touch.
- The user does every Sigma step: registering the plugin, building the workbook and running `save-session.sh`. Scripts and you never modify Sigma. The workbook is persistent and never published by a test.
- Read only `apps/sigma/.env`, `.env.test` and `.env.e2e.<mode>`. Check secrets by presence only. Never print `.auth/sigma.json`, which is a live SSO session.
- `run-cycle.sh` creates live objects. Without `--yes` it prints the plan and exits. Always confirm that the teardown `plan --verify` reports nothing left.

## Suites

| Command | What it runs | Needs |
|---|---|---|
| `bash apps/sigma/e2e/run-e2e.sh pr` (or `npm run e2e:sigma:pr`) | `harness` (the real plugin build against a fake Sigma host) and `edge-local` (the real Node edge against a stub SPCS) | Nothing. This is what CI runs |
| `bash apps/sigma/e2e/run-e2e.sh local` | Features against `sigma-server` in `local-pat` mode behind a fake plugin host | `apps/sigma/.env.test`, a local PAT |
| `bash apps/sigma/e2e/run-e2e.sh live [mode]` | `setup`, `oauth-setup`, `mocked`, `cloud`, `chat-live`, `features` and `live` against the real workbook, under one mode (default `snowflake-oauth`) | `.env.test`, `.env.e2e.<mode>` (from `e2e-stack.sh up`), a saved session |
| `bash apps/sigma/e2e/run-e2e.sh matrix [modes...]` (or `npm run e2e:sigma:matrix`) | Auth across `snowflake-oauth external-oauth keypair-service pat`, then features, chat-live, cloud, live, history, judge and node-edge (`.env.e2e.node` when present) | The same, for each mode |
| `npm run e2e:sigma` | Only the `mocked` and `cloud` projects | A saved session |

The `cloud` project (`sigma-live.spec.ts`) smoke-tests the real workbook: the shell loads, a question is answered and a control write-back round-trips.

## Saved Sigma session

There is no Sigma test user and there are no API credentials, so the live projects reuse an SSO session.

1. The user runs `bash apps/sigma/e2e/save-session.sh [--snowflake-url URL]`, signs in in the headed browser and presses Enter. This writes `apps/sigma/e2e/.auth/sigma.json` (gitignored) and also saves the Snowflake SSO cookies that the OAuth popup needs.
2. The live projects skip, rather than fail, when the session is missing or expired. Set `SIGMA_E2E_REQUIRE_SESSION=1` to make them fail instead. CI always sets it.
3. For CI, the user stores the session as the `SIGMA_STORAGE_STATE` secret on the `sigma-e2e` environment: `base64 < apps/sigma/e2e/.auth/sigma.json`. Re-run `save-session.sh` and refresh the secret when runs fail with "Sigma session expired".

## Deploy -> use -> teardown cycle

```
bash apps/sigma/e2e/run-cycle.sh <snowflake-oauth|external-oauth|keypair-service|pat> [--run ID] [--keep] [-c <conn>] --dry-run
bash apps/sigma/e2e/run-cycle.sh <mode> --run <id> --yes
```

The steps are `e2e-stack.sh up --run`, `smoke-test.sh`, `run-e2e.sh live`, then a teardown of the throwaway Snowflake objects from a trap, and finally `teardown.sh <mode> plan --run <id> --verify`. The run reuses the stable Worker that the workbook's plugin points at (`EDGE_WORKER_NAME` in `apps/sigma/.env`, default `agents-embed-sigma`). It keeps that Worker, then restores it from `apps/sigma/.env` (`set-edge-secrets.sh`, then `deploy-edge.sh`). If a run dies before the restore, run those two scripts yourself. `pat` needs `SNOWFLAKE_PAT` in `apps/sigma/.env`. `external-oauth` needs the `EXTERNAL_OAUTH_*` (Entra) keys in `apps/sigma/.env`. Show the `--dry-run` plan first. If a run dies, clean up with [sigma-teardown](../sigma-teardown/SKILL.md).

## CI

- The workflows below exist only in the maintainers' internal repo; they are not published to Snowflake-Labs. Run the same commands locally.
- `ci-sigma.yml` runs `pr` (`e2e-harness`) and `apps/sigma/scripts/tests/dry-run.sh` with no secrets.
- `e2e-sigma-live.yml` is dispatched by hand, with an optional `modes` input. It runs `run-e2e.sh matrix` on a `[self-hosted, sigma-e2e]` runner. That runner needs a static egress IP that is on the e2e users' network policies. Environment `sigma-e2e` secrets:
  - `SIGMA_E2E_ENV_TEST`
  - `SIGMA_E2E_ENV_<PAT|KEYPAIR_SERVICE|SNOWFLAKE_OAUTH|EXTERNAL_OAUTH|NODE>`
  - `SIGMA_STORAGE_STATE`
- `e2e-deploy-cycle.yml`, with `sigma: true`, runs `run-cycle.sh` for each of the `sigma_modes`. It always tears down and verifies afterwards. Environment `sigma-e2e-deploy` secrets: `SIGMA_E2E_ENV`, `SIGMA_E2E_ENV_TEST` and `SIGMA_STORAGE_STATE`.

## Docs screenshots

```
npx playwright test -c apps/sigma/e2e/playwright.capture.config.ts
```

Run it from the repo root. It runs `docs-capture.spec.ts` headless against the live workbook with the saved session, and writes the images that `docs/sigma/` references into `docs/sigma/images/`. Ask first. Afterwards, review every image for account names, emails and data before anything is committed.

## Failures

| Symptom | Cause / fix |
|---|---|
| Live projects all skipped | No saved session, or it expired. The user re-runs `save-session.sh` |
| CI fails with `SIGMA_STORAGE_STATE is empty` or `Sigma session expired` | Refresh the secret from a fresh `.auth/sigma.json` |
| `/api/*` 401 in every live test | The edge requires an `X-Edge-Session` by default. Check that the SPA reached `/session/*`. A 404 there means no edge is in front of the service |
| `edge-local` fails on T2b/T2c | The edge accepted a sessionless or Origin-less call. This is a real regression in `packages/sigma-edge` |
| Write-back tests fail with "rejected" | The admin ceiling (`SIGMA_ALLOW_WRITEBACK`) or the author setting is off, or a control's bound ID changed in the workbook |

More: [sigma-deploy failures](../sigma-deploy/references/failures.md).
