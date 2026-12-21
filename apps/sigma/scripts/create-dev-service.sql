-- Path A: create standalone AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA (SYSADMIN).
-- Run after bootstrap-dev-spcs.sql, secrets, and a linux/amd64 :latest push to IMAGE_REPO.
-- ACCOUNTADMIN must not own this service.
--
-- Access-Control-Allow-Origin below is the Sigma origin; deploy-spcs.sh rewrites it from ALLOWED_ORIGIN.
-- First install only. To roll an existing service, use deploy-spcs.sh.
-- Reference only: it boots in local-pat. The documented first install is deploy-spcs.sh --create, which renders
-- service_spec.yml for SIGMA_AUTH_MODE; a service created from this file moves with deploy-spcs.sh --respec.

USE ROLE SYSADMIN;

CREATE SERVICE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA
  IN COMPUTE POOL AGENTS_SIGMA_APP_POOL
  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_SIGMA_EAI)
  MIN_INSTANCES = 1 MAX_INSTANCES = 1
  FROM SPECIFICATION $$
spec:
  containers:
    - name: agents-sigma-app
      image: /agents_sigma_app_db/public/image_repo/agents-sigma-app:latest
      env:
        SIGMA_AUTH_MODE: local-pat
        ALLOW_INSECURE_AUTH_MODE: "1"
        SNOWFLAKE_HOST_MODE: account
        ARTIFACTS_INTEGRATION_ENABLED: "true"
        FF_FILE_UPLOAD: "true"
        FF_SKILLS: "true"
        FF_DEEP_RESEARCH: "true"
        FF_WEB_SEARCH: "true"
        FF_NATIVE_STREAM_FLAGS: "false"
        SIGMA_ALLOW_WRITEBACK: "true"
        SIGMA_WRITEBACK_KINDS: setControl,clearControl
      secrets:
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.SIGMA_SHARED_SECRET
          secretKeyRef: secret_string
          envVarName: SIGMA_SHARED_SECRET
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.SNOWFLAKE_PAT
          secretKeyRef: secret_string
          envVarName: SNOWFLAKE_PAT
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.DEFAULT_AGENT_FQN
          secretKeyRef: secret_string
          envVarName: DEFAULT_AGENT_FQN
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.AGENT_ALLOW_LIST
          secretKeyRef: secret_string
          envVarName: AGENT_ALLOW_LIST
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.ALLOWED_ORIGINS
          secretKeyRef: secret_string
          envVarName: ALLOWED_ORIGIN
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.CONFIG.SNOWFLAKE_ACCOUNT_NAME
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
        Access-Control-Allow-Origin: ["https://app.sigmacomputing.com"]
        Access-Control-Allow-Methods: ["POST", "GET"]
        Access-Control-Allow-Headers: ["Authorization", "Content-Type", "X-User-Access-Token", "X-Agents-Session"]
$$;

GRANT SERVICE ROLE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA!ALL_ENDPOINTS_USAGE
  TO ROLE AGENTS_SIGMA_USER;
GRANT SERVICE ROLE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA!ALL_ENDPOINTS_USAGE
  TO USER AGENTS_SIGMA_SVC;
SHOW ENDPOINTS IN SERVICE AGENTS_SIGMA_APP_DB.PUBLIC.AGENTS_SIGMA;
