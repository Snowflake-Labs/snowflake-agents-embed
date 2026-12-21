# Snowflake Agents Embed

Snowflake Cortex agent chat, embedded in Microsoft Teams, Tableau, Power BI, Sigma, Salesforce,
Slack, ServiceNow, Jira, SAP Fiori and any web page (Web SDK). In Teams the app is displayed as
**Snowflake Agents for Teams (Unofficial)**.

**Maintainer:** Snowflake Inc. (Snowflake Labs)
**License:** [Apache-2.0](LICENSE)

This is an open-source Snowflake Labs sample. It is **not an officially supported
Snowflake product** and is provided **as-is, with no SLA or warranty**. See [NOTICE](NOTICE).
It calls public [Cortex Agents](https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents)
APIs. It is not [Snowflake CoWork](https://docs.snowflake.com/en/user-guide/snowflake-cortex/snowflake-cowork)
(the first-party Snowsight UI) and is not the official Cortex Agents Teams integration.

This repository ships ten hosts (Teams, Tableau, Power BI, Sigma, Salesforce, Slack, ServiceNow, Jira, SAP and the Web SDK). New hosts
are added with [`docs/adding-a-host.md`](docs/adding-a-host.md).

## What it does

Users chat with a named Cortex Agent and get streamed answers with thinking steps, inline
citations, Vega-Lite charts and virtualized data tables, authenticated as the signed-in user
where the host supports it. Every host has the same shape: host UI, then an edge (Cloudflare
Worker or self-hosted Node), then an SPCS service, then Cortex Agents.

| Host | Embedding surface |
| --- | --- |
| Teams | Tab + bot (Entra SSO, then On-Behalf-Of exchange for a Snowflake token) |
| Tableau | Dashboard extension (`.trex`) |
| Power BI | Custom visual (`.pbiviz`) |
| Sigma | Custom plugin |
| Salesforce | LWC `snowflakeAgentChat` framing a Visualforce page |
| Slack | Slack app (DM, @mention, assistant pane, App Home, `/snowflake`) plus a web SPA |
| ServiceNow | Scoped app: a Snowflake Agents tab on Service Operations Workspace records, an Employee Center page and a portal widget, each framing the edge's `/embed/` page |
| Jira | Forge app (Custom UI: issue panel, project and global pages, dashboard gadget, JSM portal, settings page) plus a comment bot; Jira Cloud only |
| SAP | Fiori launchpad header plugin and object page section on S/4HANA 2023+, plus SAP Build Work Zone and SAP GUI; the ABAP system signs the user's JWT |
| Web SDK | `@snowflake-agents/web-sdk` (npm or `<edge>/sdk.js`) framing the edge's `/embed/` page in your web app |

The Teams flow, as the reference example:

```
Teams tab (React SPA)
  │ 1. Teams SSO → Entra JWT
  │ 2. POST /token/exchange   → encrypted edge session (OBO under the hood)
  │ 3. POST /api/agent/run    → edge attaches SPCS_PAT + user token
  ▼
Edge (Cloudflare Worker, or self-hosted Node)
  ▼
SPCS service (Hono): SSE relay · token exchange · Bot Framework webhook
  ▼
Snowflake Cortex Agents (:run, streaming SSE)
```

The browser never holds the service PAT or the user's Snowflake token. Details:
[`apps/teams/README.md`](apps/teams/README.md) and
[`docs/authentication-patterns.md`](docs/authentication-patterns.md). For a printable overview of the core
architecture and all ten hosts, see the [architecture PDF](docs/architecture/agents-embed-architecture.pdf)
([HTML](docs/architecture/agents-embed-architecture.html)).

## Repo layout

npm workspaces monorepo (`packages/*`, Node 22+, see `.nvmrc`).

```
apps/teams/            Deploy assets: Native App (setup SQL, SPCS specs, Streamlit
                       wizard), Dockerfiles, env templates, scripts/
apps/tableau/          Tableau extension: Native App, Dockerfiles, Path A scripts, Playwright e2e
apps/powerbi/          Power BI visual: Dockerfiles, Path A scripts, Playwright e2e
apps/sigma/            Sigma plugin: Dockerfiles, Path A scripts, Playwright e2e and docs capture (no Native App)
apps/salesforce/       Salesforce SFDX project (LWC, Apex, Visualforce), Dockerfiles, Path A scripts, e2e
apps/slack/            Slack app: manifest template, SPCS spec, Dockerfiles, Path A scripts
apps/web-sdk/          Web SDK: Dockerfiles, SPCS spec, Path A scripts, Playwright e2e
apps/servicenow/       ServiceNow: Fluent scoped app (sn-app), Dockerfiles, SPCS spec, Path A scripts, e2e
apps/jira/             Jira: Forge app manifest template, Dockerfiles, SPCS spec, Path A scripts, e2e
apps/sap/              SAP: ABAP package and ICF service, UI5 plugin and object page section, Work Zone MTA,
                       Dockerfiles, SPCS spec, Path A scripts, e2e
packages/
├── server/            SPCS backend (Hono): Bot Framework webhook, SSE relay, token exchange
├── tab/               Teams tab SPA (Vite, React); Entra SSO
├── teams-edge/        Edge: tab assets, /api/* proxy, /token/exchange, /token/link.
│                      Cloudflare Worker adapter + self-hosted Node adapter
├── tableau/           Tableau dashboard extension SPA
├── tableau-server/    Tableau SPCS backend (OAuth broker + Cortex routes)
├── tableau-edge/      Tableau edge (Worker + Node); CSP frame-ancestors for Tableau
├── powerbi/           Power BI custom visual (.pbiviz)
├── powerbi-server/    Power BI SPCS backend
├── powerbi-edge/      Power BI edge (Worker + Node); Entra SSO, gateway or shared-secret auth
├── sigma/             Sigma plugin SPA (element data, control write-back, OAuth popup)
├── sigma-server/      Sigma SPCS backend (OAuth broker + Cortex routes)
├── sigma-edge/        Sigma edge (Worker + Node); CSP frame-ancestors for Sigma
├── salesforce/        Salesforce SPA (static resource `snowflake_agents_ui`)
├── salesforce-server/ Salesforce SPCS backend
├── salesforce-edge/   Salesforce edge (Worker + Node); no pages, `/session/jwt`, `/session/service`
├── slack/             Slack web SPA (full analysis view)
├── slack-server/      Slack SPCS backend (Events API, slash command, App Home)
├── slack-edge/        Slack edge (Worker + Node); signature gate, account linking
├── web-sdk/           Web SDK embed SPA (served at `/embed/`)
├── web-sdk-server/    Web SDK SPCS backend
├── web-sdk-edge/      Web SDK edge (Worker + Node); `/embed/*`, `/sdk.js`, `/session/{jwt,oidc,service}`
├── web-sdk-client/    Published client `@snowflake-agents/web-sdk` (mount, element, React)
├── servicenow/        ServiceNow embed SPA (served at `/embed/`)
├── servicenow-server/ ServiceNow SPCS backend (OAuth broker + Cortex routes)
├── servicenow-edge/   ServiceNow edge (Worker + Node); `/embed/*`, `/session/{jwt,oauth,service}`
├── jira/              Jira Forge Custom UI SPA (issue panel, pages, gadget, JSM portal, settings)
├── jira-server/       Jira SPCS backend (comment bot, Markdown to ADF, JSM portal guard)
├── jira-edge/         Jira edge (Worker + Node); FIT verification, External OAuth issuer, `/api/jira/events`
├── sap/               SAP Fiori embed SPA (served at `/embed/`)
├── sap-server/        SAP SPCS backend
├── sap-edge/          SAP edge (Worker + Node); `/embed/*`, `/session/{jwt,service,info}`, JWKS
├── edge-core/         Host-neutral edge router, SPCS proxy, public/VPC runtime
├── chat-core/         Shared React chat UI (source-only)
├── cortex-server/     Host-neutral Snowflake/Cortex server integration (source-only)
└── teams-manifest/    Teams app manifest generator + icons
docs/                  Master install guide, auth patterns, adding a host; per-app folders teams/, tableau/, powerbi/, sigma/, salesforce/, slack/, servicenow/, jira/, sap/, web-sdk/ (docs + images);
                       architecture/ (architecture PDF and HTML)
skills/                Cortex Code skills (teams-, tableau-, powerbi-, sigma-, salesforce-, slack-, servicenow-, jira-, sap-, web-sdk-deploy,
                       *-edge-node, *-teardown, sigma-e2e, jira-e2e)
snowflake/superstore-360/   Sample Superstore data, semantic view and demo agent SQL
examples/superstore-360/   Superstore sample plus the Tableau, Power BI, Sigma and Web SDK samples
```

## Deploying

Start at [`docs/install-guide.md`](docs/install-guide.md). Its [host matrix](docs/install-guide.md#2-choose-your-host)
compares the hosts (install paths, auth and network modes, write-back, support status) and links each host's docs:

| Host | Docs | Scripts and config | Cortex Code skills |
| --- | --- | --- | --- |
| Teams | [`docs/teams/`](docs/teams/README.md) | `apps/teams/scripts/`, `apps/teams/.env` | `teams-deploy`, `teams-deploy-edge-node`, `teams-teardown` |
| Tableau | [`docs/tableau/`](docs/tableau/README.md) | `apps/tableau/scripts/`, `apps/tableau/.env` | `tableau-deploy`, `tableau-deploy-edge-node`, `tableau-teardown` |
| Power BI | [`docs/powerbi/`](docs/powerbi/README.md) | `apps/powerbi/scripts/`, `apps/powerbi/.env` | `powerbi-deploy`, `powerbi-deploy-edge-node`, `powerbi-teardown` |
| Sigma | [`docs/sigma/`](docs/sigma/README.md) | `apps/sigma/scripts/`, `apps/sigma/.env` | `sigma-deploy`, `sigma-deploy-edge-node`, `sigma-teardown`, `sigma-e2e` |
| Salesforce | [`docs/salesforce/`](docs/salesforce/README.md) | `apps/salesforce/scripts/`, `apps/salesforce/.env` | `salesforce-deploy`, `salesforce-deploy-edge-node`, `salesforce-teardown` |
| Slack | [`docs/slack/`](docs/slack/README.md) | `apps/slack/scripts/`, `apps/slack/.env` | `slack-deploy`, `slack-deploy-edge-node`, `slack-teardown` |
| ServiceNow | [`docs/servicenow/`](docs/servicenow/README.md) | `apps/servicenow/scripts/`, `apps/servicenow/.env` | `servicenow-deploy`, `servicenow-deploy-edge-node`, `servicenow-teardown` |
| Jira | [`docs/jira/`](docs/jira/README.md) | `apps/jira/scripts/`, `apps/jira/.env` | `jira-deploy`, `jira-deploy-edge-node`, `jira-teardown`, `jira-e2e` |
| SAP | [`docs/sap/`](docs/sap/README.md) ([versions](docs/sap/sap-versions.md)) | `apps/sap/scripts/`, `apps/sap/.env` | `sap-deploy`, `sap-deploy-edge-node`, `sap-teardown` |
| Web SDK | [`docs/web-sdk/`](docs/web-sdk/README.md) ([API](docs/web-sdk/sdk-api.md)) | `apps/web-sdk/scripts/`, `apps/web-sdk/.env` | `web-sdk-deploy`, `web-sdk-deploy-edge-node`, `web-sdk-teardown` |

Network modes `hybrid` and `privatelink` share [`docs/private-connectivity.md`](docs/private-connectivity.md). The skills live
under [`skills/`](skills). Each host can use a self-hosted Node edge (`apps/<host>/edge.Dockerfile`) when a Cloudflare Worker is
not allowed.

## Adding a host

New embedding surfaces reuse chat-core, cortex-server and edge-core and add only host glue.
[`docs/adding-a-host.md`](docs/adding-a-host.md) walks through the SPA, server, edge and deploy
seams with Tableau as the worked example. `npm run check:seams` enforces the split.

## Security notes

In a per-user mode Cortex runs as the signed-in user, and a missing user token is a 401 or a sign-in prompt, never a fallback
to a shared credential. Write-back is default-deny in every host that has it. Mint the service PAT with
`ROLE_RESTRICTION` and keep per-user network policies restricted. See
[`PRIVACY.md`](PRIVACY.md) and [`TERMS.md`](TERMS.md).

## Workday (not pursued)

A Workday host was explored but not built. Workday Extend pages did not offer a supported way to embed the streaming chat UI that the other hosts use, so Workday is not supported.
