-- Per-run e2e agent: a copy of SUPERSTORE_360_AGENT (which 09_agent_optional.sql has already extended with
-- code_execution, the review_analyst skill and the SUPERSTORE_DEMO_MCP reference, each gated on CAPABILITY_PROBE).
-- scripts/e2e/e2e-agent.sh substitutes __E2E_AGENT__ (a validated E2E_<RUN> identifier) and runs this file.
-- CREATE AGENT, not CREATE OR REPLACE: an existing agent of that name must fail, never be overwritten.
-- The shared MCP server and skill stage are only referenced, never created or dropped here.

EXECUTE IMMEDIATE $$
DECLARE
  spec VARIANT;
  dq   VARCHAR := CHR(36) || CHR(36);
BEGIN
  DESCRIBE AGENT SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT;
  SELECT PARSE_JSON("agent_spec") INTO :spec FROM TABLE(RESULT_SCAN(LAST_QUERY_ID()));
  -- Dollar-quoted: single-quoted literals corrupt the JSON escapes (see 09_agent_optional.sql).
  EXECUTE IMMEDIATE
    'CREATE AGENT SUPERSTORE.AGENTS.__E2E_AGENT__ COMMENT = ''e2e run agent, dropped at teardown'' '
    || 'FROM SPECIFICATION ' || :dq || TO_JSON(:spec) || :dq;
  RETURN 'created';
END;
$$;
