# Superstore 360 sample Power BI report

A one-page Power BI report on the Superstore 360 data with the Snowflake Agent visual docked on the right. Ask about what
is on screen; the visual sends the page, the bound fields, the slicer state and the Discount parameter with each turn, and
can filter the report or move the parameter back.

![Superstore 360 Overview with the agent visual](../../../docs/powerbi/images/powerbi-sample-overview.png)

| Visual | Shows |
| --- | --- |
| Cards | Total Sales, Total Profit, Profit Margin, Projected Profit |
| Slicers | Region, Discount (what-if, 0% to 50% in 5% steps) |
| Charts | Sales by Category (column), Sales by Month (line) |
| Snowflake Agent | Bound to Region, Category, Segment and the sales measures; summary data and write-back opted in |

`Projected Profit` is `[Total Profit] - [Total Sales] * Discount`, so a Discount change from the agent moves it.

## What is committed

| Path | What |
| --- | --- |
| `model/` | Semantic model (TMDL). `Sales` is an inline "Enter data" table; `Discount` is a generated what-if table |
| `report/` | Report (PBIR), page `pg01Overview` |
| `build-model.mjs` | Regenerates `model/definition/tables/Sales.tmdl` from `../data/orders.csv` |
| `publish-report.mjs` | Publishes model and report to a workspace with a service principal, refreshes the model, optionally grants users |

The data is inlined (monthly totals by Region, Country, Category and Segment), so the model refreshes with no Snowflake
data source or gateway credentials. Only the agent visual talks to Snowflake. There are no placeholders to restore: the
edge URL lives in the `.pbiviz`, not in the report.

The agent visual's `visualType` is `SnowflakeAgentsPbi3C91D7_OrgStore`, the org-store id of the GUID in
`packages/powerbi/pbiviz.json`. If you build the visual with a different GUID, change it in
`report/definition/pages/pg01Overview/visuals/v09SnowflakeAgent/visual.json`.

## Publish

Prerequisites: the [Power BI install](../../../docs/powerbi/powerbi-install.md) (service, edge, and the visual uploaded as an
**organizational visual**), and the Superstore 360 agent (`cd examples/superstore-360 && ./run-all.sh -c <conn>`).

A private visual embedded in the report definition does not load in the service, so upload the `.pbiviz` through the Admin
portal first. Then, with `PBI_TENANT_ID`, `PBI_CLIENT_ID`, `PBI_CLIENT_SECRET` and `PBI_WORKSPACE_ID` in
`apps/powerbi/.env` (or `.env.test`):

```bash
node examples/superstore-360/powerbi/publish-report.mjs --grant viewer@contoso.com:Viewer
```

The script creates the model and report on the first run and updates them in place after. The service principal needs
*Service principals can use Fabric APIs* in the tenant settings and Member or Admin on the workspace.

Open the printed URL and pick `SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT` in the visual. Write-back still needs the server
ceiling (`POWERBI_ALLOW_WRITEBACK=true`, see [§ 7](../../../docs/powerbi/powerbi-install.md#7-write-back-and-admin-ceiling)).

## Regenerate the data

```bash
node examples/superstore-360/powerbi/build-model.mjs
```

Re-run `publish-report.mjs` afterwards.
