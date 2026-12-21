-- Bootstrap for the standalone ServiceNow SPCS service (docs/servicenow/servicenow-install.md).
-- Idempotent (IF NOT EXISTS throughout) — safe to re-run.
--
-- Account objects only. The External OAuth integration (external-oauth mode) and the Snowflake OAuth integration
-- (snowflake-oauth mode) are the commented templates at the end; the first needs the instance JWT provider's public
-- key from setup-cert.sh --print. The service is created by SYSADMIN from service_spec.yml.
--
-- Run as ACCOUNTADMIN. CREATE SERVICE itself as SYSADMIN — Snowflake does not
-- allow ACCOUNTADMIN to own a service (ingress RBAC misbehaves under that owner).

CREATE DATABASE IF NOT EXISTS AGENTS_SN_APP_DB;
CREATE SCHEMA IF NOT EXISTS AGENTS_SN_APP_DB.PUBLIC;
CREATE SCHEMA IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG;
CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SN_APP_DB.PUBLIC.IMAGE_REPO;
CREATE COMPUTE POOL IF NOT EXISTS AGENTS_SN_APP_POOL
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
  EXECUTE IMMEDIATE 'CREATE OR REPLACE NETWORK RULE AGENTS_SN_APP_DB.PUBLIC.SF_EGRESS MODE = EGRESS TYPE = HOST_PORT ' ||
    'VALUE_LIST = (''' || hyphen_host || ''', ''' || underscore_host || ''', ''' || locator_host || ''')';
  RETURN 'created network rule including ' || hyphen_host;
END;
$$;

CREATE EXTERNAL ACCESS INTEGRATION IF NOT EXISTS AGENTS_SN_EAI
  ALLOWED_NETWORK_RULES = (AGENTS_SN_APP_DB.PUBLIC.SF_EGRESS)
  ENABLED = TRUE;

GRANT OWNERSHIP ON INTEGRATION AGENTS_SN_EAI TO ROLE ACCOUNTADMIN REVOKE CURRENT GRANTS;

ALTER EXTERNAL ACCESS INTEGRATION AGENTS_SN_EAI
  SET ALLOWED_NETWORK_RULES = (AGENTS_SN_APP_DB.PUBLIC.SF_EGRESS)
      ENABLED = TRUE;

CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.SERVICENOW_SHARED_SECRET
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.SNOWFLAKE_PAT
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.DEFAULT_AGENT_FQN
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.AGENT_ALLOW_LIST
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.ALLOWED_ORIGINS
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME
  TYPE = GENERIC_STRING SECRET_STRING = '';
CREATE SECRET IF NOT EXISTS AGENTS_SN_APP_DB.CONFIG.OAUTH_CLIENT_SECRET
  TYPE = GENERIC_STRING SECRET_STRING = '';

EXECUTE IMMEDIATE $$
DECLARE
  account_name STRING;
BEGIN
  account_name := LOWER(CURRENT_ORGANIZATION_NAME()) || '-' || REPLACE(LOWER(CURRENT_ACCOUNT_NAME()), '_', '-');
  EXECUTE IMMEDIATE 'ALTER SECRET AGENTS_SN_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME SET SECRET_STRING = ''' || account_name || '''';
  RETURN 'SNOWFLAKE_ACCOUNT_NAME=' || account_name;
END;
$$;

CREATE ROLE IF NOT EXISTS AGENTS_SN_USER;
GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE AGENTS_SN_USER;
GRANT USAGE ON DATABASE AGENTS_SN_APP_DB TO ROLE AGENTS_SN_USER;
GRANT USAGE ON SCHEMA AGENTS_SN_APP_DB.PUBLIC TO ROLE AGENTS_SN_USER;
GRANT USAGE ON SCHEMA AGENTS_SN_APP_DB.CONFIG TO ROLE AGENTS_SN_USER;

CREATE USER IF NOT EXISTS AGENTS_SN_SVC
  TYPE = SERVICE
  DEFAULT_ROLE = AGENTS_SN_USER
  COMMENT = 'Dedicated service identity for the ServiceNow edge SPCS_PAT';
GRANT ROLE AGENTS_SN_USER TO USER AGENTS_SN_SVC;
-- The edge's SPCS_PAT: mint-svc-pat.sh --apply runs (ROLE_RESTRICTION keeps it to the service role)
--   ALTER USER AGENTS_SN_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SN_EDGE ROLE_RESTRICTION = 'AGENTS_SN_USER' DAYS_TO_EXPIRY = 90;
-- and writes SPCS_PAT to .env. Then restrict AGENTS_SN_SVC with set-svc-network-policy.sh (AGENTS_SN_INGRESS_POLICY).

GRANT USAGE ON DATABASE AGENTS_SN_APP_DB TO ROLE SYSADMIN;
GRANT USAGE ON SCHEMA AGENTS_SN_APP_DB.PUBLIC TO ROLE SYSADMIN;
GRANT USAGE ON SCHEMA AGENTS_SN_APP_DB.CONFIG TO ROLE SYSADMIN;
GRANT READ ON IMAGE REPOSITORY AGENTS_SN_APP_DB.PUBLIC.IMAGE_REPO TO ROLE SYSADMIN;
GRANT USAGE, MONITOR, OPERATE ON COMPUTE POOL AGENTS_SN_APP_POOL TO ROLE SYSADMIN;
GRANT USAGE ON INTEGRATION AGENTS_SN_EAI TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.SERVICENOW_SHARED_SECRET TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.SNOWFLAKE_PAT TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.DEFAULT_AGENT_FQN TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.AGENT_ALLOW_LIST TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.ALLOWED_ORIGINS TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME TO ROLE SYSADMIN;
GRANT READ ON SECRET AGENTS_SN_APP_DB.CONFIG.OAUTH_CLIENT_SECRET TO ROLE SYSADMIN;
GRANT BIND SERVICE ENDPOINT ON ACCOUNT TO ROLE SYSADMIN;
GRANT CREATE SERVICE ON SCHEMA AGENTS_SN_APP_DB.PUBLIC TO ROLE SYSADMIN;

-- external-oauth mode only: trust JWTs the ServiceNow instance signs (sn_auth.GlideJWTAPI with the JWT provider
-- setup-cert.sh creates). Replace the <placeholders>: the public key from `setup-cert.sh --print-key`, the issuer = the
-- instance URL (or x_<scope>.jwt_issuer). The JWT carries aud=<account URL>, scp=session:role:<role> (x_<scope>.snowflake_role)
-- and sub = the sys_user column in x_<scope>.jwt_user_claim (user_name by default), which must equal the Snowflake LOGIN_NAME.
-- Use email only if users cannot edit sys_user.email (a write ACL, or SSO/LDAP/SCIM masters it).
-- Per-user network policies must stay restricted; do not widen them to make this work.
--
-- USE ROLE ACCOUNTADMIN;
-- CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SN_EXTOAUTH
--   TYPE = EXTERNAL_OAUTH
--   ENABLED = TRUE
--   EXTERNAL_OAUTH_TYPE = CUSTOM
--   EXTERNAL_OAUTH_ISSUER = '<https://yourinstance.service-now.com>'
--   EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '<MIIBIjANBgkq...>'
--   EXTERNAL_OAUTH_AUDIENCE_LIST = ('https://<account>.snowflakecomputing.com')
--   EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
--   EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
--   EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
--   EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')
--   EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';
-- Variant: map the ServiceNow email to the Snowflake EMAIL_ADDRESS instead (emails must then be unique in Snowflake):
--   EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'EMAIL_ADDRESS'
-- Key rotation (setup-cert.sh --rotate): ALTER SECURITY INTEGRATION AGENTS_SN_EXTOAUTH SET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '<new>';
-- The audience must be the hyphenated account URL; the issuer must match the JWT iss exactly (no trailing slash).
-- GRANT ROLE AGENTS_SN_USER TO USER <test_user>;
-- Also grant AGENTS_SN_USER USAGE on the agent, its semantic views/warehouse and any MCP connectors it uses
-- (a missing grant shows as a TOOL_NOT_ACCESSIBLE warning in the chat).
-- The SPCS container reaches Snowflake from its NAT egress range (docs/spcs-nat.md). Every mapped user's network policy
-- must allow it. For a dedicated test user: set-svc-network-policy.sh --user <test_user> --any-user --nat-cidr <cidr> --apply;
-- never widen a real person's policy.
--
-- snowflake-oauth mode only: the popup sign-in client. Copy OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET from
-- SELECT SYSTEM$SHOW_OAUTH_CLIENT_SECRETS('AGENTS_SN_OAUTH') into .env (fill-secrets.sh writes the secret).
--
-- USE ROLE ACCOUNTADMIN;
-- CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SN_OAUTH
--   TYPE = OAUTH
--   ENABLED = TRUE
--   OAUTH_CLIENT = CUSTOM
--   OAUTH_CLIENT_TYPE = 'CONFIDENTIAL'
--   OAUTH_REDIRECT_URI = 'https://<edge host>/oauth/callback'
--   OAUTH_ISSUE_REFRESH_TOKENS = TRUE
--   OAUTH_ENFORCE_PKCE = TRUE
--   BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN');
-- Set OAUTH_ROLE in .env to request a role (session:role:<ROLE>); each user still needs that role granted.

-- ---------------------------------------------------------------------------------------------------
-- e2e only (external-oauth): Snowflake users whose LOGIN_NAME equals the e2e ServiceNow users' email
-- (SN_AGENT_EMAIL / SN_EMPLOYEE_EMAIL in .env.test), so the JWT sub maps to them. The e2e stack sets
-- SERVICENOW_USER_CLAIM=email in .env (deploy-sn.sh owns these users' emails, so they are not self-edited). No password: they sign
-- in only through External OAuth. Grant AGENTS_SN_USER access to the agent under test as well, e.g.
--   GRANT USAGE ON DATABASE <db> / SCHEMA <db>.<schema> / AGENT <db>.<schema>.<agent> TO ROLE AGENTS_SN_USER;
--   plus its tools (semantic views, search services, functions, warehouse).
-- CREATE USER IF NOT EXISTS SN_E2E_AGENT LOGIN_NAME = 'sn_e2e_agent@example.com' EMAIL = 'sn_e2e_agent@example.com'
--   DEFAULT_ROLE = AGENTS_SN_USER TYPE = PERSON COMMENT = 'ServiceNow e2e agent user (External OAuth only)';
-- CREATE USER IF NOT EXISTS SN_E2E_EMPLOYEE LOGIN_NAME = 'sn_e2e_employee@example.com' EMAIL = 'sn_e2e_employee@example.com'
--   DEFAULT_ROLE = AGENTS_SN_USER TYPE = PERSON COMMENT = 'ServiceNow e2e employee user (External OAuth only)';
-- GRANT ROLE AGENTS_SN_USER TO USER SN_E2E_AGENT;
-- GRANT ROLE AGENTS_SN_USER TO USER SN_E2E_EMPLOYEE;
-- ALTER USER SN_E2E_AGENT SET NETWORK_POLICY = AGENTS_SN_INGRESS_POLICY;   -- the SPCS NAT must be allowed
-- ALTER USER SN_E2E_EMPLOYEE SET NETWORK_POLICY = AGENTS_SN_INGRESS_POLICY;
