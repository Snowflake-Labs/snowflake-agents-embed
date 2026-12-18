-- Path A: create standalone AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI (SYSADMIN).
-- Run after bootstrap-dev-spcs.sql, secrets, and a linux/amd64 :latest push to POWERBI_IMAGE_REPO.
-- ACCOUNTADMIN must not own this service.
--
-- Dev only (local-pat). Production uses apps/powerbi/service_spec.yml with entra-sso.
-- First install only. To roll an existing service, use deploy-spcs.sh.

USE ROLE SYSADMIN;

CREATE SERVICE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI
  IN COMPUTE POOL AGENTS_POWERBI_POOL
  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_POWERBI_EAI)
  MIN_INSTANCES = 1 MAX_INSTANCES = 1
  FROM SPECIFICATION $$
spec:
  containers:
    - name: agents-powerbi
      image: /agents_powerbi_db/public/powerbi_image_repo/agents-powerbi:latest
      env:
        POWERBI_AUTH_MODE: local-pat
        ALLOW_INSECURE_AUTH_MODE: "1"
        SNOWFLAKE_HOST_MODE: account
        ARTIFACTS_INTEGRATION_ENABLED: "true"
        FF_FILE_UPLOAD: "true"
        FF_SKILLS: "true"
        FF_DEEP_RESEARCH: "true"
        FF_WEB_SEARCH: "true"
        FF_NATIVE_STREAM_FLAGS: "false"
        POWERBI_ALLOW_WRITEBACK: "true"
        POWERBI_WRITEBACK_KINDS: applyFilter,clearFilter,changeParameter,selectMarks,openUrl
      secrets:
        - snowflakeSecret:
            objectName: AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_PAT
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_PAT
        - snowflakeSecret:
            objectName: AGENTS_POWERBI_DB.CONFIG.DEFAULT_AGENT_FQN
          secretKeyRef: secret_string
          envVarName: DEFAULT_AGENT_FQN
        - snowflakeSecret:
            objectName: AGENTS_POWERBI_DB.CONFIG.AGENT_ALLOW_LIST
          secretKeyRef: secret_string
          envVarName: AGENT_ALLOW_LIST
        - snowflakeSecret:
            objectName: AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME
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

GRANT SERVICE ROLE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI!ALL_ENDPOINTS_USAGE
  TO ROLE AGENTS_POWERBI_USER;
GRANT SERVICE ROLE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI!ALL_ENDPOINTS_USAGE
  TO USER AGENTS_POWERBI_SVC;
SHOW ENDPOINTS IN SERVICE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI;
