-- external-oauth mode only: trust the External OAuth JWTs the SAP edge signs (packages/sap-edge/src/issuer.ts).
-- create-oauth-integration.sh renders this from apps/sap/.env; run it by hand only after replacing:
--   REPLACE_WITH_ISSUER       SAP_OAUTH_ISSUER (default SAP_EDGE_URL), the bare edge origin with no trailing slash
--   REPLACE_WITH_PUBLIC_KEY   the edge's public key body (set-edge-secrets.sh --print-public-key, without BEGIN/END lines)
--   REPLACE_WITH_AUDIENCE     SAP_OAUTH_AUDIENCE, https://<org>-<account>.snowflakecomputing.com
--   REPLACE_WITH_ROLE         SAP_OAUTH_ROLE (AGENTS_SAP_USER)
--
-- The edge mints sub=<LOGIN_NAME> (the mapped SAP user (SAP_USER_MAP, or the user master email)), aud=<account URL> and
-- scp=session:role:<role>, valid at most 10 minutes. Only the allowed role can be assumed; ACCOUNTADMIN and friends
-- are blocked by default for External OAuth. The edge also publishes the key at <edge>/.well-known/jwks.json, but the
-- integration pins it (EXTERNAL_OAUTH_RSA_PUBLIC_KEY) so an edge compromise cannot swap the key.
-- Per-user network policies must stay restricted; do not widen them to make this work.

USE ROLE ACCOUNTADMIN;

CREATE SECURITY INTEGRATION IF NOT EXISTS SAP_EDGE_OAUTH
  TYPE = EXTERNAL_OAUTH
  ENABLED = TRUE
  EXTERNAL_OAUTH_TYPE = CUSTOM
  EXTERNAL_OAUTH_ISSUER = 'REPLACE_WITH_ISSUER'
  EXTERNAL_OAUTH_RSA_PUBLIC_KEY = 'REPLACE_WITH_PUBLIC_KEY'
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('REPLACE_WITH_AUDIENCE')
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
  EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
  EXTERNAL_OAUTH_ALLOWED_ROLES_LIST = ('REPLACE_WITH_ROLE')
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';

-- Key rotation (create-oauth-integration.sh --update): the new key goes in EXTERNAL_OAUTH_RSA_PUBLIC_KEY and the
-- previous one in EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 until no token signed with it is still live (10 minutes).
-- ALTER SECURITY INTEGRATION SAP_EDGE_OAUTH SET
--   EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '<new key body>'
--   EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '<previous key body>';
-- After the rotation: ALTER SECURITY INTEGRATION SAP_EDGE_OAUTH UNSET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2;
