# Superstore 360 sample Tableau workbook

A Tableau workbook built on the Superstore 360 data. Every dashboard has a
Snowflake Agents extension zone that opens on `SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`.
Ask about what is on screen; the zone sends the dashboard name, filters and
parameters with each turn and can apply filters back to the dashboard.

![Overview dashboard with the agent zone](screenshots/overview.png)

| Dashboard        | Shows                                                                                          | Agent zones                 |
| ---------------- | ---------------------------------------------------------------------------------------------- | --------------------------- |
| Overview         | Total sales, sales map, sales by segment and by product                                        | 1                           |
| Product          | Product view and product details                                                               | 1                           |
| Customers        | Customer overview, ranking and scatter                                                         | 1                           |
| Shipping         | Ship summary, days to ship, shipping trend                                                     | 1                           |
| Commission Model | Rep sales, quota attainment, commission projection and OTE against the `New Quota` parameter | 1                           |
| Order Details    | Product detail sheet                                                                           | 2 (one is the phone layout) |

The `Performance` sheet (sales against `Sales Target`) and the `Forecast` sheets are
in the workbook but not on a dashboard.

| Customers                                         | Shipping                                        |
| ------------------------------------------------- | ----------------------------------------------- |
| ![Customers dashboard](screenshots/customers.png) | ![Shipping dashboard](screenshots/shipping.png) |

Built with Tableau 2026.2. It needs Tableau Desktop or Cloud 2026.2 or later.

## What is committed

| Path                                                                   | What                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `superstore-snowflake-agents/superstore-snowflake-agents.twb`        | The workbook XML, the source to edit                    |
| `superstore-snowflake-agents/Image/`                                 | The 4 images the dashboards use (relative `Image/...` paths) |
| `make-workbook.sh`                                                   | Writes a working copy for your account and edge         |

Two values in the `.twb` are placeholders, because they differ per install.
`make-workbook.sh` replaces both:

| Placeholder                        | Where                                                | Uses |
| ---------------------------------- | ---------------------------------------------------- | ---- |
| `account.snowflakecomputing.com` | The Server of all three data sources                 | 6    |
| `https://your-edge.example.com`  | The extension URL of all seven agent zones           | 15   |

The role (`AGENTS_TABLEAU_USER`), warehouse (`XSMALL`) and agent
(`SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`) are the same on every install.
Generated `*.local.twb` / `*.local.twbx` files and any `.twbx` are gitignored.

## Data sources

All three use per-user Snowflake OAuth (`authentication='oauth'`, no stored
username), role `AGENTS_TABLEAU_USER` and warehouse `XSMALL` unless overridden.

| Data source      | Snowflake object                                                                                   | Built by                      |
| ---------------- | -------------------------------------------------------------------------------------------------- | ----------------------------- |
| Superstore 360   | `SUPERSTORE.AGENTS.SUPERSTORE_360_TABLEAU`                                                       | `05_semantic_view.sql`      |
| Sales Target     | `SUPERSTORE.AGENTS.SALES_TARGET` (blended with orders on month of Order Date, Category, Segment) | `06_tableau_dashboards.sql` |
| Sales Commission | `SUPERSTORE.AGENTS.SALES_COMMISSION` (one row per rep)                                           | `06_tableau_dashboards.sql` |

`SALES_TARGET` and `SALES_COMMISSION` load from `data/sales_target.csv` and
`data/sales_commission.csv`, which `scripts/generate-data.mjs` derives from the
same orders. Targets sit within 20% of actual sales, and rep sales add up to
their region's total, so the dashboards agree with the agent's answers. Their
column names keep the Tableau Superstore spelling (`"Order Date"`, `"Sales Person"`)
because the workbook's field names and blend keys use them.

## Open the workbook

1. Build the data, agent and grants (from `examples/superstore-360`):

   ```bash
   ./run-all.sh -c <conn>
   ```

   `10_grants.sql` grants `AGENTS_TABLEAU_USER` the agent and every table and view
   in `SUPERSTORE.AGENTS`. It skips a host role that does not exist on the account.
2. Install the Tableau extension ([docs/tableau/tableau-install.md](../../../docs/tableau/tableau-install.md) § 2)
   and allowlist the edge with **full data**.
3. **Generate your workbook** (from `examples/superstore-360/tableau`):

   ```bash
   ./make-workbook.sh --account-url https://<org-account>.snowflakecomputing.com \
     --edge-url https://<TAB_BASE_HOST>
   ```

   Use the edge you allowlisted in step 2. `--account-url` also takes the bare
   `<org-account>` (underscores become hyphens); `--edge-url` must be the https origin,
   and a trailing `/index.html` is dropped. The script writes
   `superstore-snowflake-agents/superstore-snowflake-agents.local.twb` next to `Image/`
   (`--out` to write elsewhere, `--twbx` to also package it with the images), checks
   that all 21 placeholders were replaced, and never edits the committed `.twb`.
4. **Open the `.local.twb` in Tableau Desktop** and **Sign In** to each data source
   with Snowflake OAuth, as role `AGENTS_TABLEAU_USER` on warehouse `XSMALL`.

   The user's default role must not be a blocked OAuth role (`ACCOUNTADMIN`,
   `SECURITYADMIN`, `ORGADMIN`), and the user needs `AGENTS_TABLEAU_USER`. Desktop
   asks once whether to allow the extension; click **Allow**. To change the server by
   hand instead, use
   **Data > [data source] > Edit Connection > Server** on each of the three data sources.
5. **Tableau Cloud**: generate with `--twbx`, so the images travel with the workbook,
   and publish with **Prompt user** credentials, so each viewer signs in to Snowflake
   as themselves. Embed nothing.

   ```bash
   python3 apps/tableau/scripts/publish-workbook.py --env apps/tableau/.env \
     --twb examples/superstore-360/tableau/superstore-snowflake-agents/superstore-snowflake-agents.local.twbx
   ```

   It needs `TABLEAU_URL` and `TABLEAU_PAT` in the env file and overwrites a
   workbook of the same name in `TABLEAU_PROJECT` (`--name`, default
   `Superstore-snowflake-agents`).

![Asking for the outliers on Customers; the zone highlights the top customer (2x speed)](screenshots/customers-chat.gif)

## Agent setting

Each zone stores its settings in the workbook under `agents-embed-context`. The
workbook sets `agentFqn` to `SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT` and opts every
zone in to all four write-back actions. Write-back still runs only if the admin ceiling allows
it (`TABLEAU_ALLOW_WRITEBACK`, off by default, and `TABLEAU_WRITEBACK_KINDS`;
[docs/tableau/tableau-install.md](../../../docs/tableau/tableau-install.md#6-admin-ceiling) § 5). An author can change the agent per zone from the zone's
**Configure** menu. `agentFqn` is the default the chat opens on, not a lock; the
server's `AGENT_ALLOW_LIST` decides which agents a user can reach.

![The agent applying Region and Order Date filters on Overview in Tableau Cloud, with write-back allowed (2x speed)](screenshots/overview-cloud-writeback.gif)

![A zone's Configure dialog in Tableau Desktop, with the Agent field set to SUPERSTORE_360_AGENT and all four write-back actions on](screenshots/desktop-configure.png)

## Changing the workbook

Edit `superstore-snowflake-agents/superstore-snowflake-agents.twb` directly in a text
editor. It is the only copy of the workbook in the repo; regenerate your working copy
with `make-workbook.sh` afterwards.

| What                                                                                                  | XML                                                                                                                                                                   | Count   |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Snowflake connection of each data source (`Sales Target`, `Sales Commission`, `Superstore 360`) | `<datasource caption='…'>` → `<connection class='snowflake' server='…' instanceurl='https://…' role='…' warehouse='…' dbname='SUPERSTORE' schema='AGENTS'>` | 3       |
| Agent zone                                                                                            | `<zone … param='[com.snowflake.agents.tableau].[0.1.0].[<edge>/index.html]'>` and its `<add-in … extension-url='<edge>/index.html'>`                            | 7 pairs |
| Extension manifest                                                                                    | `<url><edge>/index.html</url>`                                                                                                                                      | 1       |
| Zone settings (`agentFqn`, write-back opt-ins)                                                      | `<setting key='agents-embed-context' value='{…}'>`, JSON with `&quot;` for each `"`                                                                            | 7       |

The 7 zone pairs are six dashboards plus the Order Details phone layout. Rules:

- Keep the XML well formed: attributes are single-quoted, and `&`, `<` and `"`
  inside values are `&amp;`, `&lt;` and `&quot;`.
- Don't change `instance-id` values or the `federated.*` data source names; zones
  and sheets refer to them.
- Keep the placeholders: `server='account.snowflakecomputing.com'`,
  `instanceurl='https://account.snowflakecomputing.com'` and
  `https://your-edge.example.com`, so no account host or edge is committed.
- If you saved the workbook from Tableau, put both placeholders back, and remove
  `<repository-location>` elements and the `_.fcp.WorkbookFingerprinting`
  attributes on `<workbook>` (author and machine IDs).

Check, from `examples/superstore-360/tableau`:

```bash
T=superstore-snowflake-agents/superstore-snowflake-agents.twb
python3 -c "import xml.etree.ElementTree as E; E.parse('$T')"   # well formed
grep -c 'your-edge.example.com' $T                 # expect 15
grep -o 'account.snowflakecomputing.com' $T | wc -l   # expect 6
grep -o "server='[^']*'" $T | sort -u              # only the placeholder
grep -c 'repository-location' $T                   # expect 0
./make-workbook.sh --account-url test --edge-url https://edge.example.org --out /tmp/check.twb
```

## Troubleshooting

| Symptom                                             | Likely cause                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Extension zones blank or "not allowed"              | The zones still point at `your-edge.example.com`, or at an edge that is not allowlisted; re-run step 3 with the allowlisted edge |
| Zones blank in Desktop only                         | The edge predates the Desktop CSP exemption. Desktop's `~/Documents/My Tableau Repository/Logs/log.txt` shows `Refused to frame … frame-ancestors`; redeploy the edge ([docs/tableau/tableau-install.md](../../../docs/tableau/tableau-install.md) §2 step 6) |
| Can't connect to `account.snowflakecomputing.com` | You opened the committed `.twb`, not the `.local.twb` from step 3                                           |
| Commission Model or `Performance` empty           | `06_tableau_dashboards.sql` not run; `./run-all.sh -c <conn> --only 06`                                   |
| Snowflake sign-in fails with a role error           | The default role is blocked for OAuth, or the user lacks `AGENTS_TABLEAU_USER`                              |
| `Object does not exist` on a data source          | `10_grants.sql` skipped `AGENTS_TABLEAU_USER` because the role did not exist yet; re-run `--only 10`    |
| Chat opens on a different agent                     | The user picked one earlier (the last choice wins) or `SUPERSTORE_360_AGENT` is not in `AGENT_ALLOW_LIST` |
