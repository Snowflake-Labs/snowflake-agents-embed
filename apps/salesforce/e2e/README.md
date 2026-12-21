# Salesforce e2e

Separate from `npm test`; not part of PR CI. Suites: `harness` (fake LWC parent, mocked API), `edge-local`, `features` and `live` (real Lightning page, saved session in `.auth/user.json`).

## Docs capture

`docs-capture.spec.ts` writes the screenshots in `docs/salesforce/images/`. Prerequisites: a deployed stack, a saved org session (`auth.setup.ts`), the `sf` CLI logged in to `SF_ORG_ALIAS`, and `SALESFORCE_E2E_URL` set to an Account record URL. Run from the repo root:

```bash
export PATH="$(npm prefix -g)/bin:$PATH"
SALESFORCE_E2E_URL=<Account URL> npx playwright test -c apps/salesforce/e2e/playwright.capture.config.ts --project=errors   # mocked, no org
SALESFORCE_E2E_URL=<Account URL> npx playwright test -c apps/salesforce/e2e/playwright.capture.config.ts --project=setup --project=live
```

- `errors` routes the edge, so each troubleshooting state is deterministic.
- `live` updates the Account `Industry` once (a scripted agent reply, real DML) and restores it in `finally`. It records `.state/video` and `.state/gif-marks.json` for the GIF; marks are wall-clock seconds, so check frames near them before cutting (`bash scripts/docs/video-to-gif.sh <webm> docs/salesforce/images/salesforce-writeback.gif --start <s> --end <e>`).
- The greeting name, the user menu and the Created By / Last Modified By columns are masked. Shots are clipped below the Lightning header. Review every image before committing.

## Deploy-use-teardown cycle

`run-cycle.sh <mode> [--run ID]` deploys a separate stack (service `AGENTS_SFDC_E2E_<MODE>[_E2E_<ID>]`, secrets schema
`CONFIG_<MODE>[...]`, Worker `agents-embed-salesforce-<mode>[-e2e-<id>]`; names from `scripts/lib/e2e-names.sh`). It never
touches the shared install, and it refuses any name in `PROTECTED_NAMES`.

1. Create the overlay `apps/salesforce/.env.e2e.<mode>[-<id>]` (gitignored). Copy `apps/salesforce/.env` and change:
   - `EDGE_WORKER_NAME`: the run Worker name above (`run-cycle.sh <mode> --dry-run` prints it).
   - `SALESFORCE_EDGE_URL`: that Worker's URL.
   - `SPCS_BASE`: the run service's ingress URL (fill it in after step 2).
   - `SF_ORG_ALIAS`: a scratch org (`sf org create scratch -f config/project-scratch-def.json -a <alias>` from
     `apps/salesforce`, with a Dev Hub). `deploy-sfdc.sh` repoints the org's `Snowflake_Agents_Config`, so the run refuses
     the `.env` alias unless you pass `--shared-org`.
2. Create the run service once, against the overlay:
   ```bash
   STACK="ENV_FILE=apps/salesforce/.env.e2e.<mode> SERVICE=AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC_E2E_<MODE> SECRET_SCHEMA=CONFIG_<MODE>"
   env $STACK bash apps/salesforce/scripts/fill-secrets.sh --apply
   env $STACK bash apps/salesforce/scripts/deploy-spcs.sh --create
   ```
3. `bash apps/salesforce/e2e/run-cycle.sh <mode> --dry-run` prints the plan; add `--yes` to run it and `--teardown` to remove
   the stack afterwards (`scripts/teardown.sh <mode> plan` lists what exists).

The scripts log in to the org as `SF_ORG_ALIAS` from `SF_LOGIN_URL`. They ignore `sfdcLoginUrl` in `sfdx-project.json`,
which only sets the sf CLI's default for a bare `sf org login web`.
