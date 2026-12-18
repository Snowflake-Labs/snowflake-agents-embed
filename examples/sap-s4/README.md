# SAP S/4HANA example

Read-only example over SAP sales data already loaded into Snowflake (the Openflow ODP star schema `MARTS`: `FCT_SALES_ORDERS`,
`FCT_SALES_ORDER_ITEMS`, `DIM_CUSTOMER`). Run `sql/00` to `sql/05` in order after replacing `<SRC_DB>`, `<DB>`, `<SCHEMA>` and
`<WAREHOUSE>`.

| File | Creates |
|---|---|
| `00_context.sql` | the database and schema, and the placeholder list |
| `01_views.sql` | `SAP_SALES_ORDERS`, `SAP_SALES_ORDER_ITEMS` |
| `02_enrichment.sql` | `CUSTOMER_SIGNALS`: **synthetic** support and CRM signals, not from SAP |
| `03_semantic_view.sql` | `SAP_SALES_SV` |
| `04_agent.sql` | `SAP_S4_SALES_AGENT`; reads the `[SAP context]` block (SalesOrder, SoldToParty) the plugin sends |
| `05_grants.sql` | grants for `AGENTS_SAP_USER` |

The SQL was written against the discovered table and column names but has not been executed. Try: open a sales order in the
launchpad and ask "what is the status and value of this order, and does the customer have open tickets?"
