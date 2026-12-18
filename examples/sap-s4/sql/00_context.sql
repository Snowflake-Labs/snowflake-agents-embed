-- Run the files in order as a role that can create objects in <DB>.<SCHEMA>.
-- Replace the placeholders first:
--   <SRC_DB>     database holding the SAP marts (tables MARTS.FCT_SALES_ORDERS, MARTS.FCT_SALES_ORDER_ITEMS, MARTS.DIM_CUSTOMER, MARTS.DIM_MATERIAL)
--   <DB>         database for the example objects
--   <SCHEMA>     schema for the example objects
--   <WAREHOUSE>  warehouse the agent's SQL runs on
-- The SAP data is the Openflow ODP load of an S/4HANA sales model (VBAK/VBAP, KNA1, MARA). Nothing here writes to SAP.
CREATE DATABASE IF NOT EXISTS <DB>;
CREATE SCHEMA IF NOT EXISTS <DB>.<SCHEMA>;
USE SCHEMA <DB>.<SCHEMA>;
