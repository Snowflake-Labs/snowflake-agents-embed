CREATE OR REPLACE SEMANTIC VIEW <DB>.<SCHEMA>.SAP_SALES_SV
  TABLES (
    orders  AS <DB>.<SCHEMA>.SAP_SALES_ORDERS PRIMARY KEY (SALES_ORDER) WITH SYNONYMS = ('sales orders', 'orders') COMMENT = 'One row per SAP sales order',
    items   AS <DB>.<SCHEMA>.SAP_SALES_ORDER_ITEMS PRIMARY KEY (SALES_ORDER_ITEM_KEY) WITH SYNONYMS = ('order items', 'lines') COMMENT = 'One row per sales order item',
    signals AS <DB>.<SCHEMA>.CUSTOMER_SIGNALS PRIMARY KEY (SOLD_TO_PARTY) COMMENT = 'SYNTHETIC support and CRM signals per sold-to party (not from SAP)'
  )
  RELATIONSHIPS (
    items_to_orders AS items (SALES_ORDER) REFERENCES orders,
    orders_to_signals AS orders (SOLD_TO_PARTY) REFERENCES signals
  )
  DIMENSIONS (
    orders.sales_order AS SALES_ORDER WITH SYNONYMS = ('order number', 'sales document') COMMENT = '10-digit zero-padded sales order number, e.g. 0000004769',
    orders.sold_to_party AS SOLD_TO_PARTY WITH SYNONYMS = ('customer number', 'SoldToParty') COMMENT = 'Customer number, e.g. USCU_L03',
    orders.customer_name AS CUSTOMER_NAME,
    orders.country AS COUNTRY,
    orders.order_date AS ORDER_DATE,
    orders.currency AS CURRENCY,
    orders.overall_status AS OVERALL_STATUS COMMENT = 'SAP overall processing status: A open, B in process, C completed',
    orders.delivery_status AS DELIVERY_STATUS,
    orders.purchase_order_by_customer AS PURCHASE_ORDER_BY_CUSTOMER,
    items.material AS MATERIAL,
    items.item_text AS ITEM_TEXT,
    items.plant AS PLANT,
    signals.churn_risk AS CHURN_RISK COMMENT = 'Synthetic',
    signals.renewal_date AS CONTRACT_RENEWAL_DATE COMMENT = 'Synthetic'
  )
  METRICS (
    orders.net_value AS SUM(orders.NET_VALUE) WITH SYNONYMS = ('revenue', 'order value') COMMENT = 'Net value in the document currency; do not add across currencies',
    orders.order_count AS COUNT(orders.SALES_ORDER),
    items.item_quantity AS SUM(items.ORDER_QUANTITY),
    signals.open_tickets AS SUM(signals.OPEN_SUPPORT_TICKETS) COMMENT = 'Synthetic',
    signals.avg_nps AS AVG(signals.NPS_SCORE) COMMENT = 'Synthetic'
  )
  COMMENT = 'SAP S/4HANA sales orders joined with synthetic CRM signals';
