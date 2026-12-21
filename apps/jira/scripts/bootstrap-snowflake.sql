-- Bootstrap for the standalone Jira SPCS service (docs/jira/jira-install.md).
-- Idempotent (IF NOT EXISTS throughout) — safe to re-run.
--
-- Account objects only. The External OAuth integration (external-oauth mode) is create-oauth-integration.sql,
-- rendered by create-oauth-integration.sh with the edge's public key. The service is created by SYSADMIN from
-- service_spec.yml (deploy-spcs.sh --create).
--
-- Run as ACCOUNTADMIN. CREATE SERVICE itself as SYSADMIN — Snowflake does not
-- allow ACCOUNTADMIN to own a service (ingress RBAC misbehaves under that owner).

CREATE DATABASE IF NOT EXISTS AGENTS_JIRA_APP_DB;
CREATE SCHEMA IF NOT EXISTS AGENTS_JIRA_APP_DB.PUBLIC;
CREATE SCHEMA IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG;
CREATE SCHEMA IF NOT EXISTS AGENTS_JIRA_APP_DB.STATE;
CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_JIRA_APP_DB.PUBLIC.IMAGE_REPO;
CREATE COMPUTE POOL IF NOT EXISTS AGENTS_JIRA_APP_POOL
  MIN_NODES = 1
  MAX_NODES = 1
  INSTANCE_FAMILY = CPU_X64_XS
  AUTO_RESUME = TRUE
  AUTO_SUSPEND_SECS = 3600;

-- Egress: this account's Cortex / OAuth host forms.
EXECUTE IMMEDIATE $$
DECLARE
  hyphen_host STRING;
  underscore_host STRING;
  locator_host STRING;
  region STRING;
  cloud STRING;
  region_id STRING;
BEGIN
  hyphen_host := LOWER(CURRENT_ORGANIZATION_NAME()) || '-' || REPLACE(LOWER(CURRENT_ACCOUNT_NAME()), '_', '-') || '.snowflakecomputing.com:443';
  underscore_host := LOWER(CURRENT_ORGANIZATION_NAME()) || '-' || LOWER(CURRENT_ACCOUNT_NAME()) || '.snowflakecomputing.com:443';
  region := CURRENT_REGION();
  cloud := LOWER(SPLIT_PART(region, '_', 1));
  region_id := REPLACE(LOWER(SUBSTR(region, LENGTH(cloud) + 2)), '_', '-');
  locator_host := LOWER(CURRENT_ACCOUNT()) || '.' || region_id || '.' || cloud || '.snowflakecomputing.com:443';
  EXECUTE IMMEDIATE 'CREATE OR REPLACE NETWORK RULE AGENTS_JIRA_APP_DB.PUBLIC.SF_EGRESS MODE = EGRESS TYPE = HOST_PORT ' ||
    'VALUE_LIST = (''' || hyphen_host || ''', ''' || underscore_host || ''', ''' || locator_host || ''')';
  RETURN 'created network rule including ' || hyphen_host;
END;
$$;

-- Egress: the comment bot replies through the Forge app token, which is spent only on api.atlassian.com
-- (the FIT's apiBaseUrl). No Jira site host is needed.
CREATE NETWORK RULE IF NOT EXISTS AGENTS_JIRA_APP_DB.PUBLIC.ATLASSIAN_EGRESS
  MODE = EGRESS TYPE = HOST_PORT
  VALUE_LIST = ('api.atlassian.com:443');

CREATE EXTERNAL ACCESS INTEGRATION IF NOT EXISTS AGENTS_JIRA_EAI
  ALLOWED_NETWORK_RULES = (AGENTS_JIRA_APP_DB.PUBLIC.SF_EGRESS, AGENTS_JIRA_APP_DB.PUBLIC.ATLASSIAN_EGRESS)
  ENABLED = TRUE;

GRANT OWNERSHIP ON INTEGRATION AGENTS_JIRA_EAI TO ROLE ACCOUNTADMIN REVOKE CURRENT GRANTS;

ALTER EXTERNAL ACCESS INTEGRATION AGENTS_JIRA_EAI
  SET ALLOWED_NETWORK_RULES = (AGENTS_JIRA_APP_DB.PUBLIC.SF_EGRESS, AGENTS_JIRA_APP_DB.PUBLIC.ATLASSIAN_EGRESS)
      ENABLED = TRUE;

-- Every secret the spec mounts exists from here on (empty until fill-secrets.sh --apply).
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.JIRA_SHARED_SECRET
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.SNOWFLAKE_PAT
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.SNOWFLAKE_PRIVATE_KEY
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.DEFAULT_AGENT_FQN
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.AGENT_ALLOW_LIST
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_JIRA_APP_DB.CONFIG.ALLOWED_ORIGINS
  TYPE = GENERIC_STRING SECRET_STRING = '';

-- Comment-bot dedupe claims and the issue-to-thread map. Columns match kvTableDdl in
-- packages/cortex-server/src/snowflake/sql-kv.ts; EXPIRES_AT is NULL for durable keys.
-- The service writes it with its own SPCS token, so the owning role (SYSADMIN) needs DML.
CREATE TABLE IF NOT EXISTS AGENTS_JIRA_APP_DB.STATE.JIRA_STATE (
  K STRING NOT NULL PRIMARY KEY,
  V STRING NOT NULL,
  UPDATED_AT TIMESTAMP_NTZ,
  EXPIRES_AT TIMESTAMP_NTZ
);

-- AGENTS_JIRA_USER: the edge PAT's restricted role and the External OAuth role (JIRA_OAUTH_ROLE). Grant it to
-- every mapped Jira user's Snowflake user.
CREATE ROLE IF NOT EXISTS AGENTS_JIRA_USER;
GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE AGENTS_JIRA_USER;
GRANT USAGE ON DATABASE AGENTS_JIRA_APP_DB TO ROLE AGENTS_JIRA_USER;
GRANT USAGE ON SCHEMA AGENTS_JIRA_APP_DB.PUBLIC TO ROLE AGENTS_JIRA_USER;

-- AGENTS_JIRA_PORTAL: the service-desk portal identity (JIRA_PORTAL_AUTH_MODE=keypair-service). It may use only
-- JIRA_PORTAL_AGENT_FQN; grant nothing else to it.
CREATE ROLE IF NOT EXISTS AGENTS_JIRA_PORTAL;
GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE AGENTS_JIRA_PORTAL;

CREATE USER IF NOT EXISTS AGENTS_JIRA_SVC
  TYPE = SERVICE
  DEFAULT_ROLE = AGENTS_JIRA_USER
  COMMENT = 'Dedicated service identity for the Jira edge SPCS_PAT';
GRANT ROLE AGENTS_JIRA_USER TO USER AGENTS_JIRA_SVC;

CREATE USER IF NOT EXISTS AGENTS_JIRA_PORTAL_SVC
  TYPE = SERVICE
  DEFAULT_ROLE = AGENTS_JIRA_PORTAL
  COMMENT = 'Service-desk portal identity for the Jira server (key-pair only)';
GRANT ROLE AGENTS_JIRA_PORTAL TO USER AGENTS_JIRA_PORTAL_SVC;
-- Portal only: its public key is registered by grant-agent.sh --portal --register-key --apply (from
-- JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE).

GRANT USAGE ON DATABASE AGENTS_JIRA_APP_DB TO ROLE SYSADMIN;
GRANT USAGE ON SCHEMA AGENTS_JIRA_APP_DB.PUBLIC TO ROLE SYSADMIN;
GRANT USAGE ON SCHEMA AGENTS_JIRA_APP_DB.CONFIG TO ROLE SYSADMIN;
GRANT USAGE ON SCHEMA AGENTS_JIRA_APP_DB.STATE TO ROLE SYSADMIN;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE AGENTS_JIRA_APP_DB.STATE.JIRA_STATE TO ROLE SYSADMIN;
GRANT READ ON IMAGE REPOSITORY AGENTS_JIRA_APP_DB.PUBLIC.IMAGE_REPO TO ROLE SYSADMIN;
GRANT USAGE, MONITOR, OPERATE ON COMPUTE POOL AGENTS_JIRA_APP_POOL TO ROLE SYSADMIN;
GRANT USAGE ON INTEGRATION AGENTS_JIRA_EAI TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.JIRA_SHARED_SECRET TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.SNOWFLAKE_PAT TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.SNOWFLAKE_PRIVATE_KEY TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.DEFAULT_AGENT_FQN TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.AGENT_ALLOW_LIST TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_JIRA_APP_DB.CONFIG.ALLOWED_ORIGINS TO ROLE SYSADMIN;
GRANT BIND SERVICE ENDPOINT ON ACCOUNT TO ROLE SYSADMIN;
GRANT CREATE SERVICE ON SCHEMA AGENTS_JIRA_APP_DB.PUBLIC TO ROLE SYSADMIN;

-- Next, from the repo root (each prints its SQL and runs it only with --apply):
--   bash apps/jira/scripts/grant-agent.sh --apply             USAGE on DEFAULT_AGENT_FQN, its schema, database and
--                                                             JIRA_QUERY_WAREHOUSE to AGENTS_JIRA_USER
--   bash apps/jira/scripts/grant-agent.sh --portal --register-key --apply    the same for JIRA_PORTAL_AGENT_FQN and AGENTS_JIRA_PORTAL, plus the portal user's key
--   bash apps/jira/scripts/set-svc-network-policy.sh --nat-cidr <cidr> --apply
--                                                             AGENTS_JIRA_INGRESS_POLICY on AGENTS_JIRA_SVC
--   bash apps/jira/scripts/set-svc-network-policy.sh --portal --nat-cidr <cidr> --apply
--                                                             AGENTS_JIRA_PORTAL_POLICY (NAT only) on AGENTS_JIRA_PORTAL_SVC
-- The objects the agent's tools use (semantic views, search services) still need their own grants; a missing one
-- shows as a TOOL_NOT_ACCESSIBLE warning in the chat. Give AGENTS_JIRA_PORTAL nothing beyond its one agent.
--
-- The SPCS container reaches Snowflake from its NAT egress range (docs/spcs-nat.md). Every External OAuth user's
-- network policy must allow it. For a dedicated test user, set-svc-network-policy.sh --user <name> --nat-cidr <cidr> --apply
-- (--any-user outside AGENTS_JIRA_*); never widen a real person's policy. The edge maps a Jira user to the LOGIN_NAME equal to their Atlassian email (or JIRA_USER_MAP).
