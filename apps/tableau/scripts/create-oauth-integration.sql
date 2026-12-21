-- snowflake-oauth only: the CUSTOM OAuth client the Tableau edge's sign-in broker uses (PKCE, refresh tokens,
-- an RS256 client assertion or the client secret). Rendered and run by create-oauth-integration.sh as
-- ACCOUNTADMIN after bootstrap-dev-spcs.sql and set-svc-network-policy.sh --apply; do not run it by hand.
--
-- REPLACE_WITH_REDIRECT_URI is OAUTH_REDIRECT_URI (the edge's /oauth/callback, which the container sends as
-- redirect_uri: the two must match exactly).
-- Role: with OAUTH_ROLE set (the script defaults it to AGENTS_TABLEAU_USER) the broker requests
-- session:role:<ROLE>, so any-role mode stays off and that role is pre-authorized. --any-role switches to
-- OAUTH_ANY_ROLE_MODE = 'ENABLE' (the user's DEFAULT_ROLE, which must not be blocked) and drops the list.
-- Network policy: the token request and Cortex calls with the user's token come from the SPCS NAT and are
-- checked against this integration's policy, not the user's. AGENTS_TABLEAU_INGRESS_POLICY holds that NAT.
-- Read the client id and secret with SYSTEM$SHOW_OAUTH_CLIENT_SECRETS and --format json (the script does);
-- the plain table render truncates OAUTH_CLIENT_ID.

USE ROLE ACCOUNTADMIN;

CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_TABLEAU_OAUTH
  TYPE = OAUTH ENABLED = TRUE
  OAUTH_CLIENT = CUSTOM
  OAUTH_CLIENT_TYPE = 'CONFIDENTIAL'
  OAUTH_REDIRECT_URI = 'REPLACE_WITH_REDIRECT_URI'
  OAUTH_ISSUE_REFRESH_TOKENS = TRUE
  OAUTH_ENFORCE_PKCE = TRUE
  OAUTH_ANY_ROLE_MODE = 'DISABLE'
  PRE_AUTHORIZED_ROLES_LIST = ('REPLACE_WITH_ROLE')
  BLOCKED_ROLES_LIST = ('ACCOUNTADMIN', 'ORGADMIN', 'SECURITYADMIN')
  NETWORK_POLICY = REPLACE_WITH_NETWORK_POLICY
  COMMENT = 'Snowflake Agents for Tableau: edge sign-in broker (snowflake-oauth)';
