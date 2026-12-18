-- Grants for the role the SAP host signs users in as (AGENTS_SAP_USER, created by apps/sap/scripts/bootstrap-snowflake.sql).
-- A semantic view grant alone is not enough: the role also needs SELECT on the views and table it reads, and on the
-- SAP marts those views select from.
GRANT USAGE ON DATABASE <DB> TO ROLE AGENTS_SAP_USER;
GRANT USAGE ON SCHEMA <DB>.<SCHEMA> TO ROLE AGENTS_SAP_USER;
GRANT SELECT ON VIEW <DB>.<SCHEMA>.SAP_SALES_ORDERS TO ROLE AGENTS_SAP_USER;
GRANT SELECT ON VIEW <DB>.<SCHEMA>.SAP_SALES_ORDER_ITEMS TO ROLE AGENTS_SAP_USER;
GRANT SELECT ON TABLE <DB>.<SCHEMA>.CUSTOMER_SIGNALS TO ROLE AGENTS_SAP_USER;
GRANT SELECT ON SEMANTIC VIEW <DB>.<SCHEMA>.SAP_SALES_SV TO ROLE AGENTS_SAP_USER;
GRANT USAGE ON AGENT <DB>.<SCHEMA>.SAP_S4_SALES_AGENT TO ROLE AGENTS_SAP_USER;
GRANT USAGE ON WAREHOUSE <WAREHOUSE> TO ROLE AGENTS_SAP_USER;
-- If <SRC_DB> is a different database, the views read it as their owner, so no grant on it is needed for this role.
-- Cortex Agents resolve permissions from the user's DEFAULT role: set it with
--   ALTER USER <login> SET DEFAULT_ROLE = AGENTS_SAP_USER;   (and a default warehouse)
-- Then set DEFAULT_AGENT_FQN to <DB>.<SCHEMA>.SAP_S4_SALES_AGENT in apps/sap/.env.
