# Superstore 360 — a sample Cortex Agent

`SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT` is a demo agent over synthetic retail data.
It turns on every Cortex Agent tool type the account accepts:
- Analyst over a semantic view
- Cortex Search with clickable citations
- charts
- three custom `generic` tools
- web search
- code execution with a skill
- a Snowflake-managed MCP server

The Teams and Tableau hosts in this repo use it as their sample agent, and the Web SDK examples in
[`web-sdk/`](web-sdk/README.md) embed it in a plain HTML page and a React portal.

## What it builds

`SUPERSTORE.PUBLIC` holds the base data, loaded from the CSVs in `data/`. Everything
else is in `SUPERSTORE.AGENTS`.

| Object | Type | Purpose |
|---|---|---|
| `PUBLIC.ORDERS` / `PEOPLE` / `RETURNS` (+ `_V` views) | tables | Base data: 10,000 order lines, 6 people, 284 returned orders |
| `PRODUCT_REVIEWS`, `REVIEW_SEEDS` | tables | Synthetic reviews (about 3,000) built from 680 LLM-generated seeds |
| `ORDER_LINES`, `PRODUCTS`, `REGIONS`, `CUSTOMERS`, `DELIVERY_MODES` | tables | Fact and conformed dimensions for the semantic view |
| `PRODUCT_REVIEWS_SEARCH` | Cortex Search service | Backs the `Review_Search` tool |
| `SUPERSTORE_360` | semantic view | Orders and reviews, 4 conformed dimensions, verified queries |
| `FORECAST_SALES`, `CUSTOMER_HEALTH_SCORE`, `SUMMARISE_PRODUCT_REVIEWS` | functions | The three `generic` tools |
| `SKILLS` | stage | The `review_analyst` skill (`skills/review_analyst/`) |
| `CAPABILITY_PROBE` | table | Which optional spec features this account accepts |
| `SUPERSTORE_DEMO_MCP` | MCP server | Wraps `Review_Search` and `Superstore_Analyst` as MCP tools (no OAuth) |
| `SUPERSTORE_360_AGENT` | agent | The agent |
| `SUPERSTORE_360_TABLEAU`, `SALES_TARGET`, `SALES_COMMISSION` | view, tables | Read by the sample Tableau workbook |

The agent's tools:

| `tool_spec.type` | Name | Notes |
|---|---|---|
| `cortex_analyst_text_to_sql` | `Superstore_Analyst` | Points at the `SUPERSTORE_360` semantic view |
| `cortex_search` | `Review_Search` | `id_column` is a URL, so citations link out |
| `data_to_chart` | `data_to_chart` | |
| `generic` | `forecast_sales`, `customer_health_score`, `summarise_product_reviews` | SQL functions |
| `web_search` | `web_search` | Optional, only if the probe accepts it |
| `code_execution` | `code_execution` | Optional; `permission_policy: always_allow`, plus the `review_analyst` skill |

When the probe accepts it, the agent also gets `mcp_servers: [SUPERSTORE.AGENTS.SUPERSTORE_DEMO_MCP]`.

## Prerequisites

- **The [`snow` CLI](https://docs.snowflake.com/developer-guide/snowflake-cli/index)**,
  with a connection in `~/.snowflake/config.toml`.
- **The connection's role** must be able to:
  - create a database, a Cortex Search service, a semantic view, an agent and an MCP server;
  - grant on them to the host roles.
  `ACCOUNTADMIN` or `SYSADMIN` works.
- **A warehouse named `XSMALL`.** The search service, the agent's tools and the grants all
  use it.
- **Cortex features on the account:**
  - `AI_COMPLETE` (for step 03)
  - Cortex Search
  - Cortex Agents
- **Node 22+.** Needed only for the scripts in `scripts/`.

## Run it

```bash
cd examples/superstore-360
./run-all.sh -c <conn>                 # every step
./run-all.sh -c <conn> --only 08       # one step
./run-all.sh -c <conn> --from 05       # this step onwards
FORCE_RESEED=1 ./run-all.sh -c <conn> --only 03   # regenerate the LLM review seeds
```

Every step is idempotent, so a second full run also ends in `ALL CHECKS PASSED`.
The one exception is step 03: it keeps `REVIEW_SEEDS` if the table is already
populated, because rebuilding it costs about 680 `AI_COMPLETE` calls. Those calls
take up most of a first run. `FORCE_RESEED=1` drops the table first.

`run-all.sh` runs every `sql/[0-9][0-9]_*.sql` file in order, from this folder (the
`PUT file://data/...` paths are relative to it). It never uses `snow sql --variable`.
That flag turns on client-side templating, which breaks the `$$`-quoted agent specs.
If you run a file by hand, don't use that flag either.

| Step | File | What it does |
|---|---|---|
| 00 | `sql/00_base_database.sql` | `SUPERSTORE` database and the `PUBLIC` base tables, loaded from `data/` |
| 01 | `sql/01_capability_probe.sql` | Probes which optional spec features the account accepts; writes `CAPABILITY_PROBE` |
| 02 | `sql/02_schema.sql` | `AGENTS` schema, `SKILLS` stage, uploads the skill |
| 03 | `sql/03_synthetic_reviews.sql` | Review seeds (`AI_COMPLETE`) and the `PRODUCT_REVIEWS` corpus |
| 04 | `sql/04_search_service.sql` | `PRODUCT_REVIEWS_SEARCH` |
| 05 | `sql/05_semantic_view.sql` | Conformed dimensions, `SUPERSTORE_360` and the `SUPERSTORE_360_TABLEAU` view |
| 06 | `sql/06_tableau_dashboards.sql` | `SALES_TARGET` and `SALES_COMMISSION` for the Tableau workbook |
| 07 | `sql/07_generic_tools.sql` | The three `generic` tool functions |
| 08 | `sql/08_agent.sql` | `SUPERSTORE_360_AGENT` with the GA tools |
| 09 | `sql/09_agent_optional.sql` | Merges in only the optional tools that step 01 accepted |
| 10 | `sql/10_grants.sql` | Grants to the host roles |
| 11 | `sql/11_verify.sql` | Assertions; raises on the first failure |

## Grants

`10_grants.sql` gives `AGENTS_TEAMS_USER` and `AGENTS_TABLEAU_USER` the same access:
- the agent
- the semantic view and the tables behind it
- the search service, the functions, the `SKILLS` stage and the MCP server
- `XSMALL`
- `SNOWFLAKE.CORTEX_USER`

A role that does not exist yet is skipped. After you install another host, re-run
`--only 10`.

Re-runs keep the host roles' grants, with one exception:
- The semantic view and `SUPERSTORE_360_TABLEAU` are created with `COPY GRANTS`.
- Tables replaced by steps 03, 05 and 06 get their `SELECT` back from the schema's
  `FUTURE TABLES` grant.
- The exception is `CREATE OR REPLACE AGENT` in step 08: it drops every `USAGE` grant
  on the agent. `run-all.sh` always runs 10 after 08. If you re-run 08 by hand,
  re-run `--only 10` after it.

Grants made outside this folder (for example, to a Tableau service role) are not
covered by the future grants. A re-run of 03, 05 or 06 drops them on the replaced
tables, so re-apply them by hand.

## Verify

```bash
./run-all.sh -c <conn> --only 11
```

Step 11 checks:
- every object exists;
- the agent spec still has all its GA tools;
- each `generic` tool's `input_schema` names match its function's parameters;
- returned orders rate clearly lower than other orders;
- no dimension double-counts sales;
- each host role holds its grants.

It ends in `ALL CHECKS PASSED`.

Then ask the agent its own sample questions. A few good ones:

- *Which sub-categories have the highest sales but the worst review ratings, and are
  those the ones being returned?* (Analyst across both fact tables)
- *Why are customers unhappy with our bookcases?* (Search, with citations)
- *What is the projected sales trend for the North region over the next six months?*
  (`forecast_sales`)
- *How healthy is our highest-spending customer, and have they left bad reviews?*
  (`customer_health_score` and Search)
- *Which delivery mode is associated with the worst customer sentiment?*

## Optional extras

`sql/optional/github_mcp.sql` attaches an external MCP server backed by a free GitHub
OAuth App. It reproduces the per-user OAuth flow and the `003001` "authentication
required" warning. `run-all.sh` never runs it. Fill in its two placeholders, then run:

```bash
snow sql -c <conn> -f sql/optional/github_mcp.sql
```

## Using it from Teams and Tableau

- **Teams:** set `DEFAULT_AGENT_FQN=SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`. See
  [docs/teams/teams-install.md](../../docs/teams/teams-install.md).
- **Tableau:** [tableau/](tableau/README.md) has a sample workbook with six dashboards,
  each with an agent zone pinned to this agent. Its data comes from steps 05 and 06.
  It ships with a placeholder Snowflake server and edge URL; `tableau/make-workbook.sh`
  writes a copy for your account and edge, as in
  [Open the workbook](tableau/README.md#open-the-workbook). See
  [docs/tableau/tableau-install.md](../../docs/tableau/tableau-install.md#2-install-path-a-standalone-spcs) § 2 step 9.

## Dev tools

| Script | What it does | Reads |
|---|---|---|
| `scripts/generate-data.mjs [seed]` | Regenerates `data/*.csv` (default seed 360, deterministic) | nothing |
| `scripts/check-synonyms.sh -c <conn> [view]` | Finds synonyms claimed by two columns of one logical table; exits non-zero on a finding | `snow` connection |
| `scripts/test-sample-questions.mjs` | Asks the live agent its own `sample_questions` and grades latency, tool calls and errors | `apps/teams/.env` (`SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_PAT`), or `ENV_FILE` |
| `scripts/capture-events.mjs` | Runs fixed prompts against the `:run` API and records the SSE events to `temp/superstore-360-events.json` | same as above |

## Data

Every customer, product and manager is invented. `scripts/generate-data.mjs` writes
the CSVs deterministically from a seed, so `node scripts/generate-data.mjs` reproduces
the committed files byte for byte. Review ratings are derived from real signals:
- whether the order was returned
- negative profit
- heavy discount

So the corpus answers "are the badly reviewed products the ones being returned?". The
cost is that the rating distribution is bell-shaped rather than realistic. The review
text is LLM-generated, so the exact counts change if you reseed.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `401 the agent does not exist or access is not authorized` from a host | Step 08 ran without 10 after it, so the agent lost its `USAGE` grant. Run `--only 10` |
| `Object does not exist` on a table in Tableau or Analyst | Step 10 skipped the role because it didn't exist yet (run `--only 10`), or a table step dropped a grant made by hand (re-apply it) |
| The agent works for one user but not another | Cortex Agents resolve permissions from the user's **default** role, which also needs a default warehouse it can use |
| No MCP tool, and no error | A missing MCP grant fails silently. Check `SHOW GRANTS ON MCP SERVER SUPERSTORE.AGENTS.SUPERSTORE_DEMO_MCP` |
| Step 09 adds nothing | The account rejected those features. Read `SELECT * FROM SUPERSTORE.AGENTS.CAPABILITY_PROBE` |
| A hand edit to the agent spec has no effect | `COMMIT` creates a version but doesn't move `DEFAULT`. Follow it with `ALTER AGENT … SET DEFAULT_VERSION = 'LAST'` and check `is_default` in `SHOW VERSIONS IN AGENT` |
| `agent spec is invalid` on a hand-written spec | Quote the spec with `$$`, not single quotes. Snowflake unescapes `\"` and `\n` inside single-quoted strings |
| Step 04 or 08 fails on the warehouse | `XSMALL` doesn't exist, or the role can't use it |

## Known gaps

The chat-core SSE parser handles every event this agent emits. These parts are
still untested against it:
- **`ask_user_question` and `permission_decision`** never fire. Every tool here is
  read-only, and `code_execution` is `always_allow`, so the chat-core panels for them
  are covered only by unit tests.
- **Out of scope:**
  - side-effecting tools (email, write-back procedures)
  - an `agent_toolset` composition agent
  - `CORTEX_EXTENSION` skills
  - more corpora, such as support tickets or policy PDFs
