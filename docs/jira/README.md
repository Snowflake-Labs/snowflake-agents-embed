# Snowflake Agents for Jira (Unofficial)

A Forge app for Jira Cloud (Jira Software and Jira Service Management) that hosts the shared chat UI in an issue panel,
the issue context, a global and a project page, a dashboard gadget and (optionally) the JSM customer portal, plus a comment
bot. It is backed by an edge and an SPCS service. Start with the [master install guide](../install-guide.md) and its
[host matrix](../install-guide.md#2-choose-your-host); auth design is in [authentication-patterns.md](../authentication-patterns.md).

| Doc | Use it to |
|---|---|
| [jira-install.md](jira-install.md) | Get a Jira site and Forge access, install (Path A), pick auth and network modes, set write-back, verify, operate and tear down |
| [jira-architecture.md](jira-architecture.md) | Understand the Forge app, identity, streaming, write-back, the bot and the portal guard |
| [jira-troubleshooting.md](jira-troubleshooting.md) | Fix install and runtime errors by symptom |
| [jira-private-connectivity.md](jira-private-connectivity.md) | Optional `hybrid` and `privatelink` setup |

There is no Native App for Jira: install with the scripts in `apps/jira/`. The Forge app is installed privately on your own
site; it is not on the Atlassian Marketplace. Jira Data Center is not supported.

Cortex Code skills: [`jira-deploy`](../../skills/jira-deploy/SKILL.md), [`jira-deploy-edge-node`](../../skills/jira-deploy-edge-node/SKILL.md),
[`jira-teardown`](../../skills/jira-teardown/SKILL.md) and [`jira-e2e`](../../skills/jira-e2e/SKILL.md). Scripts and config:
[`apps/jira/`](../../apps/jira/).

## Regenerating the images

The images in [`images/`](images/) come from `apps/jira/e2e/docs-capture.spec.ts`. Run from the repo root:

```bash
npm run build:jira:harness
npx playwright test -c apps/jira/e2e/playwright.capture.config.ts --project=errors   # offline, no credentials
npx playwright test -c apps/jira/e2e/playwright.capture.config.ts --project=live     # e2e sites; ask first
```

`errors` renders the panel's error states from the harness build with stubbed responses. `live` uses the saved session
(`apps/jira/e2e/save-session.sh`) and the deployed stack: it creates a throwaway `SFAGT*` project on `JIRA_E2E_SITE` (issue panel,
write-back, comment bot, project settings, a dashboard gadget), raises one request in the `SFJSM*` service desk on
`JIRA_E2E_JSM_SITE` (portal), and deletes them again. The project settings capture needs `JIRA_FORGE_APP_ARI` and
`JIRA_FORGE_ENVIRONMENT_ID` in `apps/jira/.env.test`.

The capture masks the signed-in person's name, email and avatars (in Jira and in the app's frame) and replaces the chat's
greeting, but review every image before you commit it: no unmasked names, emails, site hosts, account ids or tokens.
