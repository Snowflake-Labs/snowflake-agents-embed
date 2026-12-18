# Test report definition

`global-setup.ts` first publishes `../model/` as the semantic model `Snowflake Agents E2E Model`
(inline `#table` import, no gateway; columns Region, Category, Sales, Discount), then publishes every file
here as the report `Snowflake Agents E2E`, replacing `__SEMANTIC_MODEL_ID__` in `definition.pbir`.

One page (`pg01Overview`) holds the custom visual (`SnowflakeAgentsPbi3C91D7`) with Region and Discount in the
`fields` role and Discount in the `parameters` role.

The private visual is registered as a `CustomVisual` resource package in `definition/report.json`.
`global-setup.ts` builds the `.pbiviz` with `package-visual.sh` (shared-secret mode, edge URL = the mocked
`EDGE_ORIGIN`), unpacks it, and uploads `visual.js`, `visual.css` and `visual.pbiviz.json` under
`CustomVisuals/SnowflakeAgentsPbi3C91D7/resources/`.
