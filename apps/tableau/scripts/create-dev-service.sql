-- Path A: create standalone AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU (SYSADMIN).
-- Run after bootstrap-dev-spcs.sql, secrets, and a linux/amd64 :latest push to IMAGE_REPO.
-- ACCOUNTADMIN must not own this service.
--
-- Replace REPLACE_WITH_TAB_BASE_HOST with TAB_BASE_HOST (no scheme).
-- First install only. To roll an existing service, use deploy-spcs.sh.
-- Reference only: it boots in local-pat. The documented first install is deploy-spcs.sh --create, which renders
-- service_spec.yml for TABLEAU_AUTH_MODE; a service created from this file moves with deploy-spcs.sh --respec.

USE ROLE SYSADMIN;

CREATE SERVICE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU
  IN COMPUTE POOL AGENTS_TABLEAU_APP_POOL
  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_TABLEAU_EAI)
  MIN_INSTANCES = 1 MAX_INSTANCES = 1
  FROM SPECIFICATION $$
spec:
  containers:
    - name: agents-tableau-app
      image: /agents_tableau_app_db/public/image_repo/agents-tableau-app:latest
      env:
        TABLEAU_AUTH_MODE: local-pat
        ALLOW_INSECURE_AUTH_MODE: "1"
        SNOWFLAKE_HOST_MODE: account
        ARTIFACTS_INTEGRATION_ENABLED: "true"
        FF_FILE_UPLOAD: "true"
        FF_SKILLS: "true"
        FF_DEEP_RESEARCH: "true"
        FF_WEB_SEARCH: "true"
        FF_NATIVE_STREAM_FLAGS: "false"
        TABLEAU_ALLOW_WRITEBACK: "true"
        TABLEAU_WRITEBACK_KINDS: applyFilter,clearFilter,changeParameter,selectMarks
      secrets:
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.TABLEAU_SHARED_SECRET
          secretKeyRef: secret_string
          envVarName: TABLEAU_SHARED_SECRET
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.SNOWFLAKE_PAT
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_PAT
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.DEFAULT_AGENT_FQN
          secretKeyRef: secret_string
          envVarName: DEFAULT_AGENT_FQN
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.AGENT_ALLOW_LIST
          secretKeyRef: secret_string
          envVarName: AGENT_ALLOW_LIST
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.ALLOWED_ORIGINS
          secretKeyRef: secret_string
          envVarName: ALLOWED_ORIGIN
        - snowflakeSecret:
            objectName: AGENTS_TABLEAU_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME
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
      corsSettings:
        Access-Control-Allow-Origin: ["https://REPLACE_WITH_TAB_BASE_HOST"]
        Access-Control-Allow-Methods: ["POST", "GET"]
        Access-Control-Allow-Headers: ["Authorization", "Content-Type", "X-User-Access-Token", "X-Agents-Session"]
$$;

GRANT SERVICE ROLE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU!ALL_ENDPOINTS_USAGE
  TO ROLE AGENTS_TABLEAU_USER;
GRANT SERVICE ROLE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU!ALL_ENDPOINTS_USAGE
  TO USER AGENTS_TABLEAU_SVC;
SHOW ENDPOINTS IN SERVICE AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU;
