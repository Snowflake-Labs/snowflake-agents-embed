# Jira e2e

Separate from `npm test`. Run from the repo root.

| Project | What | Needs |
|---|---|---|
| `harness` | The real SPA build (`packages/jira/dist-harness`) with a fake `@forge/bridge` (`window.__fakeForge`, `harness/fakeForge.ts`) and every `/api` call mocked: Forge session mint, the `[Jira context]` preamble per surface, `jira-action` write-back (ceiling ∩ project settings), the project settings page, the gadget edit view and the JSM portal. Also the live guard's self-test (`live-guard.spec.ts`). | `npm run build:jira:harness` |
| `edge-local` | The real Node edge (`packages/jira-edge/src/node/server.ts`) in front of a stub SPCS, a loopback Forge JWKS (`JIRA_FIT_JWKS_URL` + `JIRA_ALLOW_TEST_FIT_ISSUER=1`) and a stub Jira REST as the FIT's `apiBaseUrl`: FIT checks, pat and external-oauth sessions (the forwarded JWT verifies against the edge's `/.well-known/jwks.json`), origin and CORS refusals, the comment-event filter, portal tagging, boot refusals. | nothing |
| `features-local-pat` | Shared F1-F10 (`e2e/shared/features.ts`) on Vite with the fake Forge, against a local-pat `jira-server`. `E2E_JIRA_LOCAL=1`. | `apps/jira/.env` with a Snowflake PAT (real Snowflake) |
| `live-rest` | `live/jira-rest.spec.ts`: the server's `createJiraClient` and `markdownToAdf` against the sandbox. No browser, no Snowflake. | `JIRA_E2E_SITE`, `JIRA_USERNAME`, `JIRA_API_TOKEN` |
| `live-bot` | `live/bot.spec.ts`: the deployed comment bot (trigger, edge, SPCS server) answering REST comments. | the above, plus a deployed stack |
| `setup`, `live-ui`, `features` | The deployed Forge app: issue panel (`panel.spec.ts`) and dashboard gadget (`gadget.spec.ts`) on the sandbox, JSM portal (`portal.spec.ts`) on the JSM site, and F1-F10 (`features`). | the above, `JIRA_FORGE_APP_ARI` and a saved session |

```bash
npm run build:jira:harness && npm run e2e:jira:pr                     # harness + edge-local, no credentials
E2E_JIRA_LOCAL=1 npx playwright test -c apps/jira/e2e/playwright.config.ts --project=features-local-pat
npx playwright test -c apps/jira/e2e/playwright.config.ts --project=live-rest
npx playwright test -c apps/jira/e2e/playwright.config.ts --project=live-bot
bash apps/jira/e2e/save-session.sh                                   # once, headed, you complete 2FA
node apps/jira/e2e/find-customui-origin.mjs                          # the Custom UI origin for ALLOWED_ORIGIN (read-only)
npx playwright test -c apps/jira/e2e/playwright.config.ts --project=setup --project=live-ui --project=features
```

## Live tiers

Env comes only from `apps/jira/.env.test` (template `apps/jira/.env.test.example`). Every live spec skips with the
reason (`load-env.ts` `liveSkipReason` / `liveRestSkipReason`) until its keys and, for the UI tiers, `.auth/jira.json`
exist. `JIRA_E2E_REQUIRE=1` (the live workflows) fails instead of skipping (`helpers/gate.ts`), including an expired session in `setup`.

Never point the e2e at production. `helpers/site.ts` is the only way the specs reach Jira. It enforces the same site split as
`apps/jira/scripts/teardown.sh`:

| Scope | Site | Keys |
|---|---|---|
| software (panel, gadget, REST, bot, features) | `JIRA_E2E_SITE`, a bare `<site>.atlassian.net` whose host contains `sandbox` | `SFAGT*` only (`JIRA_E2E_PROJECT_PREFIX`) |
| JSM (portal) | `JIRA_E2E_JSM_SITE` (any bare `<site>.atlassian.net`; the sandbox has no JSM), else `JIRA_E2E_SITE` | `SFJSM*` only (`JIRA_E2E_JSM_PREFIX`) |

A request to the other scope's site, or a path or JSON body naming a key outside the scope's prefix, is refused before it
is sent. `SAM1` and `SMS` are refused everywhere. A prefix may be narrowed (`SFAGTX`), never widened.

Each spec creates its own `SFAGT<run>` project (company-managed Kanban, led by the e2e user) and deletes it in `afterAll`.
If a run dies before that, `apps/jira/scripts/teardown.sh` removes leftover prefixed projects. The portal spec uses an
existing service desk on the JSM site whose key starts with `SFJSM` (create one by hand; the spec raises and deletes one request) and
needs `JIRA_PORTAL_AUTH_MODE=keypair-service` on the edge and server. The gadget spec creates and deletes a dashboard.

Write-back in the panel and portal specs is skipped (`cap-skip`) when the agent answers in prose or the admin ceiling
excludes `addComment`; when the chip reports success, the comment must exist over REST, written as the e2e user.

The comment bot's hidden-email path is manual (`BOT4` is a `fixme`): hide the e2e user's email in the Atlassian
profile, post `/snowflake hi` and expect a reply that says the email is hidden.

## Docs capture

`docs-capture.spec.ts` with `playwright.capture.config.ts` regenerates `docs/jira/images/` (projects `errors`, offline, and `live`,
on the e2e sites with the same guards). See [docs/jira/README.md](../../../docs/jira/README.md#regenerating-the-images).
