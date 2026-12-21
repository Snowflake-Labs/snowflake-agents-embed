# Snowflake Agents for Power BI (Unofficial)

Power BI custom visual that embeds Cortex agent chat. The chat UI is bundled into the
`.pbiviz`; there is no iframe loader and the edge serves no static assets.

See [docs/powerbi/powerbi-install.md](../../docs/powerbi/powerbi-install.md) for the Entra app, tenant settings,
org-store upload, and the **private-visual AAD limitation** with its shared-secret fallback, which is the recommended default for private org-store visuals.

Packages: `packages/powerbi` (visual), `packages/powerbi-server` (SPCS backend),
`packages/powerbi-edge` (Cloudflare Worker / Node edge).

```bash
cp apps/powerbi/.env.example apps/powerbi/.env   # fill in
bash apps/powerbi/scripts/validate-env.sh
bash apps/powerbi/scripts/package-visual.sh      # -> packages/powerbi/dist/snowflakeAgents.pbiviz
```
