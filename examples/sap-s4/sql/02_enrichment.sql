-- SYNTHETIC, ILLUSTRATIVE DATA. Not from SAP and not real: stands in for CRM and support data that SAP does not hold, so the
-- agent can answer questions that span SAP and non-SAP sources. Values are derived from a hash of the customer number.
CREATE OR REPLACE TABLE <DB>.<SCHEMA>.CUSTOMER_SIGNALS
COMMENT = 'SYNTHETIC example data (not from SAP): support and CRM signals per SAP sold-to party.' AS
SELECT CUSTOMER AS SOLD_TO_PARTY,
       MOD(ABS(HASH(CUSTOMER, 1)), 9)                                 AS OPEN_SUPPORT_TICKETS,
       ROUND(20 + MOD(ABS(HASH(CUSTOMER, 2)), 70), 0)                 AS NPS_SCORE,
       DATEADD(day, MOD(ABS(HASH(CUSTOMER, 3)), 330), CURRENT_DATE()) AS CONTRACT_RENEWAL_DATE,
       CASE MOD(ABS(HASH(CUSTOMER, 4)), 3) WHEN 0 THEN 'Low' WHEN 1 THEN 'Medium' ELSE 'High' END AS CHURN_RISK,
       'synthetic'                                                    AS DATA_SOURCE
FROM <SRC_DB>.MARTS.DIM_CUSTOMER;
