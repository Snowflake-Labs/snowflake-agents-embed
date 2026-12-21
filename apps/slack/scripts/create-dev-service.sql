-- Create the Slack SPCS service (docs/slack/slack-install.md Path A). Run after bootstrap-dev-spcs.sql
-- and fill-dev-secrets.sh. Not idempotent: CREATE SERVICE fails if the service exists; roll an
-- existing one with deploy-spcs.sh.
--
-- Replace before running:
--   REPLACE_WITH_SLACK_QUERY_WAREHOUSE  SLACK_QUERY_WAREHOUSE from apps/slack/.env
--   REPLACE_WITH_SLACK_AUTH_MODE        SLACK_AUTH_MODE
--   REPLACE_WITH_EDGE_PUBLIC_URL        EDGE_PUBLIC_URL (bare https origin)
--
-- The service runs as SYSADMIN, because Snowflake does not let ACCOUNTADMIN own a service. The SQL
-- state store runs MERGE through the SQL API with the service's SPCS token, which uses the service's
-- QUERY_WAREHOUSE, so SYSADMIN needs USAGE on it.

USE ROLE ACCOUNTADMIN;
GRANT USAGE ON WAREHOUSE REPLACE_WITH_SLACK_QUERY_WAREHOUSE TO ROLE SYSADMIN;

USE ROLE SYSADMIN;

CREATE SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK
  IN COMPUTE POOL AGENTS_SLACK_APP_POOL
  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_SLACK_EAI)
  QUERY_WAREHOUSE = REPLACE_WITH_SLACK_QUERY_WAREHOUSE
  MIN_INSTANCES = 1
  MAX_INSTANCES = 1
  FROM SPECIFICATION $$
spec:
  containers:
    - name: agents-slack-app
      image: /agents_slack_app_db/public/image_repo/agents-slack-app:latest
      env:
        # snowflake-oauth (default) | external-oauth | pat | keypair-service. local-pat is refused here.
        SLACK_AUTH_MODE: REPLACE_WITH_SLACK_AUTH_MODE
        # Bare https origin of the edge; the sign-in and web chat links point at it.
        EDGE_PUBLIC_URL: REPLACE_WITH_EDGE_PUBLIC_URL
        SNOWFLAKE_HOST_MODE: account
        # Created by bootstrap-dev-spcs.sql. Written with the SPCS token through the SQL API, so
        # the service needs QUERY_WAREHOUSE (create-dev-service.sql).
        SLACK_STATE_TABLE: AGENTS_SLACK_APP_DB.STATE.SLACK_STATE
        # keypair-service only: the Snowflake user SNOWFLAKE_PRIVATE_KEY belongs to.
        SNOWFLAKE_USER: ""
        SLACK_ALLOW_KEYPAIR: "0"
        # Write-back admin ceiling (default deny). A channel or DM opts in under it with
        # /snowflake writeback or the Home toggle. createCanvas also needs canvases:write (create-app.sh).
        # deploy-spcs.sh --sync-writeback copies these three from apps/slack/.env into a live service.
        SLACK_ALLOW_WRITEBACK: "false"
        SLACK_WRITEBACK_KINDS: postMessage,scheduleMessage,openUrl
        SLACK_WRITEBACK_CHANNELS: ""
        # Guests and Slack Connect users from other organizations are refused (a private reply) unless set to 1.
        # In the service modes they would use the shared Snowflake identity.
        SLACK_ALLOW_GUESTS: "0"
        SLACK_ALLOW_EXTERNAL_USERS: "0"
        # Web chat features (the same set the other hosts turn on). deploy-spcs.sh --sync-features copies these into a live service.
        FF_FILE_UPLOAD: "true"
        FF_SKILLS: "true"
        FF_DEEP_RESEARCH: "true"
        FF_WEB_SEARCH: "true"
        FF_RICH_COMPOSER: "true"
        FF_NATIVE_STREAM_FLAGS: "false"
      secrets:
        # Verifies Slack request signatures (http transport).
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_SIGNING_SECRET
          secretKeyRef: secret_string
          envVarName: SLACK_SIGNING_SECRET
        # xoxb- bot token for the Web API.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_BOT_TOKEN
          secretKeyRef: secret_string
          envVarName: SLACK_BOT_TOKEN
        # Optional; looked up with auth.test when empty.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_BOT_USER_ID
          secretKeyRef: secret_string
          envVarName: SLACK_BOT_USER_ID
        # Required: the one workspace the bot answers (T…).
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_TEAM_ID
          secretKeyRef: secret_string
          envVarName: SLACK_TEAM_ID
        # Optional CSV of Slack user ids allowed to set a channel agent.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_CHANNEL_ADMINS
          secretKeyRef: secret_string
          envVarName: SLACK_CHANNEL_ADMINS
        # Required in every mode: the edge sends it as X-Agents-Session (32+ chars).
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SLACK_SHARED_SECRET
          secretKeyRef: secret_string
          envVarName: SLACK_SHARED_SECRET
        # Optional; signs share links.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SHARE_SIGNING_SECRET
          secretKeyRef: secret_string
          envVarName: SHARE_SIGNING_SECRET
        # pat mode: the service user's PAT.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SNOWFLAKE_PAT
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_PAT
        # keypair-service mode: PEM for SNOWFLAKE_USER.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SNOWFLAKE_PRIVATE_KEY
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_PRIVATE_KEY
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.DEFAULT_AGENT_FQN
          secretKeyRef: secret_string
          envVarName: DEFAULT_AGENT_FQN
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.AGENT_ALLOW_LIST
          secretKeyRef: secret_string
          envVarName: AGENT_ALLOW_LIST
        # Optional; defaults to EDGE_PUBLIC_URL.
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.ALLOWED_ORIGINS
          secretKeyRef: secret_string
          envVarName: ALLOWED_ORIGIN
        - snowflakeSecret:
            objectName: AGENTS_SLACK_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_ACCOUNT
      resources:
        requests:
          cpu: "0.5"
          memory: 512Mi
        limits:
          cpu: "1"
          memory: 1Gi
      readinessProbe:
        port: 3000
        path: /healthz
  endpoints:
    - name: https
      port: 3000
      public: true
$$;

-- The edge's SPCS_PAT belongs to AGENTS_SLACK_SVC (role AGENTS_SLACK_USER); both need the endpoint.
GRANT SERVICE ROLE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SLACK_USER;

SHOW ENDPOINTS IN SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK;
