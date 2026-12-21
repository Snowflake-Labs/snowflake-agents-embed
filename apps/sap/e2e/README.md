# SAP e2e

Three Playwright projects in `playwright.config.ts`: `harness` (real SPA build in a fake launchpad page, no credentials; part of
`npm run e2e:sap:pr`), `edge-local` (the Node edge in front of a stub upstream) and `live` (the CAL launchpad; needs `apps/sap/.env.test`).

## Docs capture

`docs-capture.spec.ts` writes the screenshots in `docs/sap/images/`. Run from the repo root:

```bash
npm run build:sap:harness
npx playwright test -c apps/sap/e2e/playwright.capture.config.ts --project=errors   # harness, no SAP system
npx playwright test -c apps/sap/e2e/playwright.capture.config.ts --project=live     # the CAL launchpad as SFA_E2E_AGT
```

The live project needs the plugin registered (and `SFA_E2E_AGT` to hold a sales role such as `SAP_BR_INTERNAL_SALES_REP`, so `SalesOrder-display` opens) (install section 4), the edge deployed and `SFA_E2E_AGT` mapped to a Snowflake user.
The shell avatar is hidden in every shot because it carries the test user's name. Review each image for names, emails and real hosts
before committing. The PFCG screenshots (`sap-pfcg-*.png`) are taken by hand in SAP GUI.
The write-back shots add a test note to sales order 3974, so they run only with `SAP_E2E_CAPTURE_WRITEBACK=1`. The agent's warehouse
(`SAP_POC_WH`) needs `USAGE` for the Snowflake role `AGENTS_SAP_USER`, or the agent answers with a warehouse error.
