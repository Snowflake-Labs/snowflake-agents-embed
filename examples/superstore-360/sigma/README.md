# Superstore 360 on Sigma

A hand-built Sigma workbook that hosts the Snowflake agent plugin. Sigma has no workbook
publishing API here, so the workbook and the plugin registration are manual, one-time steps.

## 1. Build the workbook

1. In Sigma, create a workbook on the `SUPERSTORE` Snowflake data (Orders, Returns, People).
2. Add controls the agent can set and clear (names matter, the agent addresses them by control ID):
   - `Region` (list), `Segment` (list), `Category` (list)
   - `Order Date` (date range)
3. Add a few elements that use those controls: a KPI (Sales, Profit), a bar chart (Sales by Category) and a table of orders.
4. Save the workbook and copy its URL into `SIGMA_WORKBOOK_URL` in `apps/sigma/.env.test`.

## 2. Add the plugin (once per Sigma org, admin only)

1. Deploy the edge (`apps/sigma/scripts/deploy-edge.sh`) and note its URL.
2. In Sigma: Administration > Plugins > Add.
3. Name `snowflake-agents-dev`, Production URL = the edge URL (for local dev, `http://localhost:8791`).
4. In the workbook: Add element > UI > Plugin > `snowflake-agents-dev`.
5. In the plugin's editor panel choose the data source element and, if wanted, turn on write-back
   (`setControl`, `clearControl`). Effective write-back is the admin ceiling (`SIGMA_ALLOW_WRITEBACK`,
   default off) intersected with this author toggle.

## 3. Save a session for live e2e

Live e2e reuses a logged-in browser session instead of Sigma API credentials:

```
bash apps/sigma/e2e/save-session.sh
```

Log in to Sigma in the browser that opens, then close it. The session lands in `apps/sigma/e2e/.auth/`
(gitignored). Re-run it when the session expires.
