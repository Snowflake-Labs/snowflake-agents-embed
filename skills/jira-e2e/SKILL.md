---
name: jira-e2e
version: "1.0"
description: >
  Runs the Jira host's e2e tiers: the PR tiers (SPA against a fake Forge bridge, the Node edge with a loopback token issuer) and,
  on request, the live tiers against throwaway projects on the Jira sandbox (REST, Forge UI, comment bot). Use when the user asks
  to test the Jira host, run live Jira tests or refresh the saved Atlassian session.
user-invocable: true
allowed-tools:
  - read
  - bash
---

# Jira e2e

Reference: [jira-install.md Appendix B](../../docs/jira/jira-install.md#appendix-b-e2e-and-live-integration-tests) and
`apps/jira/e2e/README.md`.

## Rules

- PR tiers need no secrets and touch nothing live: `npm run build:jira:harness && npm run e2e:jira:pr`.
- Live tiers touch the Jira sandbox (and, for JSM, `SFJSM*` projects on `JIRA_E2E_JSM_SITE`), and the UI and bot tiers also the
  deployed edge and SPCS service. Ask before every live run, naming the sites.
- Live specs create and delete only `SFAGT<run>` (sandbox) and `SFJSM<run>` (JSM site) projects and refuse `SAM1`, `SMS` and every
  other key. Never relax the guard.
- Read only `apps/jira/.env.test`. Never print `JIRA_API_TOKEN`, `JIRA_PASSWORD` or the saved session.
- The user signs in for `save-session.sh` (`! bash apps/jira/e2e/save-session.sh`) and completes any 2FA.

## Steps

1. PR tiers: `npm run build:jira:harness && npm run e2e:jira:pr`.
2. Live REST (no Snowflake): `npx playwright test --config apps/jira/e2e/playwright.config.ts --project=live-rest`.
3. Live UI and bot (install on the sandbox first, [jira-deploy](../jira-deploy/SKILL.md)): refresh the session, then
   `--project=live-ui --project=live-bot`.
4. Afterwards: `bash apps/jira/scripts/teardown.sh plan`, then (approved) `down --yes --keep-forge --keep-worker --keep-snowflake`.
5. Report pass, fail and skip counts with each failure verbatim.
