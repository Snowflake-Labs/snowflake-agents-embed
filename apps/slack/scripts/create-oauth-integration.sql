-- snowflake-oauth mode only: the CUSTOM OAuth client the Slack edge uses to link a Slack user
-- to their Snowflake login (PKCE, refresh tokens). Run as ACCOUNTADMIN after bootstrap-dev-spcs.sql.
--
-- Replace REPLACE_WITH_EDGE_HOST with the edge host (no scheme). The redirect is the edge's
-- /link/callback, not the SPCS endpoint: the edge holds the client secret and the link store.
-- Read the client id and secret with SYSTEM$SHOW_OAUTH_CLIENT_SECRETS('AGENTS_SLACK_OAUTH')
-- using --format json; the plain table render truncates OAUTH_CLIENT_ID.
--
-- external-oauth reuses the account's existing Entra EXTERNAL_OAUTH integration (upn to login_name).
--
-- Role: the edge requests SNOWFLAKE_OAUTH_SCOPE (.env.example: session:role:AGENTS_SLACK_USER), so a linked session
-- runs as AGENTS_SLACK_USER only; grant that role to each Slack user's Snowflake login. Any-role mode is off and
-- SYSADMIN is blocked with the privileged roles, so no linked token can run as an admin role.
-- Refresh tokens last 30 days (Snowflake allows 1 to 90); after that the user signs in again from Slack.

USE ROLE ACCOUNTADMIN;

CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SLACK_OAUTH
  TYPE = OAUTH ENABLED = TRUE
  OAUTH_CLIENT = CUSTOM
  OAUTH_CLIENT_TYPE = 'CONFIDENTIAL'
  OAUTH_REDIRECT_URI = 'https://REPLACE_WITH_EDGE_HOST/link/callback'
  OAUTH_ISSUE_REFRESH_TOKENS = TRUE
  OAUTH_REFRESH_TOKEN_VALIDITY = 2592000
  OAUTH_ENFORCE_PKCE = TRUE
  OAUTH_ANY_ROLE_MODE = 'DISABLE'
  PRE_AUTHORIZED_ROLES_LIST = ('AGENTS_SLACK_USER')
  BLOCKED_ROLES_LIST = ('ACCOUNTADMIN', 'ORGADMIN', 'SECURITYADMIN', 'SYSADMIN');
