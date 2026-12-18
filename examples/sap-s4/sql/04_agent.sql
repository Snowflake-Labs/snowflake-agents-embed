CREATE OR REPLACE AGENT <DB>.<SCHEMA>.SAP_S4_SALES_AGENT
  PROFILE = '{"display_name":"SAP Sales Assistant","color":"#29B5E8"}'
  COMMENT = 'Answers questions about the SAP sales order in view, and about SAP sales joined with non-SAP customer signals.'
FROM SPECIFICATION $$
models:
  orchestration: auto
orchestration:
  budget:
    seconds: 120
    tokens: 16000
instructions:
  system: |
    You are a sales assistant for an SAP S/4HANA system. The user is working in the SAP Fiori launchpad.
    When the message starts with an [SAP context] block, that is the object the user has open: use its SalesOrder key
    (10 digits, zero-padded in the data) and SoldToParty to answer "this order", "this customer" and similar questions
    before asking for anything. Amounts are in the document currency; never add across currencies.
    CUSTOMER_SIGNALS (tickets, NPS, renewal date, churn risk) is synthetic example data, not from SAP: say so when you use it.
    You can suggest an SAP action in a sap-action block only when the user asks for it; writes always need the user's Confirm click.
  response: Be concise. Show the key numbers first, then a one-line interpretation.
  sample_questions:
    - question: What is the status and value of this sales order?
    - question: What else has this customer ordered in the last 12 months?
    - question: Which of our top customers by revenue have a high churn risk and open support tickets?
tools:
  - tool_spec:
      type: cortex_analyst_text_to_sql
      name: sales
      description: SAP sales orders, items and synthetic customer signals
  - tool_spec:
      type: data_to_chart
      name: chart
      description: Draws a chart from a result
tool_resources:
  sales:
    semantic_view: <DB>.<SCHEMA>.SAP_SALES_SV
    execution_environment:
      type: warehouse
      warehouse: <WAREHOUSE>
$$;
