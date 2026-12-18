# Forge app shell

`manifest.template.yml` is the Forge manifest with `REPLACE_*` placeholders. `apps/jira/scripts/deploy-forge.sh` renders it
to `manifest.yml`, copies the SPA build (`packages/jira/dist` plus `icon.svg`) to `static/chat/`, then runs `forge lint`,
`forge deploy` and `forge install`. Both outputs are gitignored. Never commit a rendered manifest: it names your app and edge.

The app has no Forge functions, so nothing runs on Atlassian except the UI. See `docs/jira/jira-architecture.md`.
