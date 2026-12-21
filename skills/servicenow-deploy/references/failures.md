# ServiceNow failure index

Match the exact message, then open the entry in
[servicenow-troubleshooting.md](../../../docs/servicenow/servicenow-troubleshooting.md) for cause and fix. Do not fix from this
table alone.

| Message or symptom | Entry |
|---|---|
| `401 User is not authenticated` from the REST API, `login_cpw.do` | [N1](../../../docs/servicenow/servicenow-troubleshooting.md#n1) |
| `401 access_denied` / `server_error` from `/oauth_token.do` | [N2](../../../docs/servicenow/servicenow-troubleshooting.md#n2) |
| `now-sdk install` refused: user, role or Identity Type | [N3](../../../docs/servicenow/servicenow-troubleshooting.md#n3) |
| `Node kind ... is not allowed in Fluent files`, `Symbol(CallExpressionShape)` in a script | [N4](../../../docs/servicenow/servicenow-troubleshooting.md#n4) |
| `Keys file is out-of-date` | [N5](../../../docs/servicenow/servicenow-troubleshooting.md#n5) |
| Scope must start with the vendor prefix / over 18 characters | [N6](../../../docs/servicenow/servicenow-troubleshooting.md#n6) |
| `docker not found`, Docker API unreachable | [N7](../../../docs/servicenow/servicenow-troubleshooting.md#n7) |
| `already exists. Drop --create` / `does not exist. First deploy: ...` | [N8](../../../docs/servicenow/servicenow-troubleshooting.md#n8) |
| `service did not reach READY`, container restarts | [N9](../../../docs/servicenow/servicenow-troubleshooting.md#n9) |
| `setup-cert.sh` fails, `JWT provider or Snowflake account URL is not configured` | [N10](../../../docs/servicenow/servicenow-troubleshooting.md#n10) |
| `Worker "agents-embed-servicenow" was not found`, `SPCS_VPC_SERVICE_ID is unset or a placeholder` | [N11](../../../docs/servicenow/servicenow-troubleshooting.md#n11) |
| `assemble-assets: missing build output`, `Embed page not built` | [N12](../../../docs/servicenow/servicenow-troubleshooting.md#n12) |
| `The agent service refused this instance (HTTP 403).` | [N13](../../../docs/servicenow/servicenow-troubleshooting.md#n13) |
| No answer; `390422` / `network_policy_blocked` in the service log | [N14](../../../docs/servicenow/servicenow-troubleshooting.md#n14) |
| `Snowflake did not accept your ServiceNow sign-in (HTTP 401).`, 390303, 390318, 390144 | [N15](../../../docs/servicenow/servicenow-troubleshooting.md#n15) |
| `The agent service is not set up for this sign-in method (HTTP 409).`, `--live` mode mismatch | [N16](../../../docs/servicenow/servicenow-troubleshooting.md#n16) |
| `ServiceNow could not create a sign-in token: ...` | [N17](../../../docs/servicenow/servicenow-troubleshooting.md#n17) |
| `ServiceNow did not answer the sign-in request.`, `Not running inside ServiceNow.` | [N18](../../../docs/servicenow/servicenow-troubleshooting.md#n18) |
| `The agent service is unavailable (HTTP 5xx).`, `Proxy misconfigured`, `Edge misconfigured` | [N19](../../../docs/servicenow/servicenow-troubleshooting.md#n19) |
| Blank frame, `refused to connect`, CSP `frame-ancestors` / `frame-src` | [N20](../../../docs/servicenow/servicenow-troubleshooting.md#n20) |
| `Snowflake Agents is not available: ...`, `is not configured yet` | [N21](../../../docs/servicenow/servicenow-troubleshooting.md#n21) |
| Chat missing in the workspace, no record context | [N22](../../../docs/servicenow/servicenow-troubleshooting.md#n22) |
| `The sign-in popup was blocked.`, `Could not start sign-in.`, `Sign-in expired.` | [N23](../../../docs/servicenow/servicenow-troubleshooting.md#n23) |
| `You do not have access to that resource.`, `TOOL_NOT_ACCESSIBLE` | [N24](../../../docs/servicenow/servicenow-troubleshooting.md#n24) |
| `Your ServiceNow user has no email` (or the configured claim) | [N25](../../../docs/servicenow/servicenow-troubleshooting.md#n25) |
| `This action is not enabled here.`, `Action "<kind>" is not allowed.` | [N26](../../../docs/servicenow/servicenow-troubleshooting.md#n26) |
| `This action is turned off on this instance` | [N27](../../../docs/servicenow/servicenow-troubleshooting.md#n27) |
| `Not applied: "<field>" can't be changed here. ...`, `This field cannot be changed here` | [N28](../../../docs/servicenow/servicenow-troubleshooting.md#n28) |
| `Not applied: records can't be created in "<table>" here.` | [N29](../../../docs/servicenow/servicenow-troubleshooting.md#n29) |
| `Not applied: there is no current record.`, `Record not found` | [N30](../../../docs/servicenow/servicenow-troubleshooting.md#n30) |
| `You cannot ...`, `The update was rejected`, `The insert was rejected` | [N31](../../../docs/servicenow/servicenow-troubleshooting.md#n31) |
| `Only https links can be opened.` / `openUrl needs a valid https URL.` | [N32](../../../docs/servicenow/servicenow-troubleshooting.md#n32) |
| `openRecord` replaces the workspace, wrong workspace path | [N33](../../../docs/servicenow/servicenow-troubleshooting.md#n33) |
| PDI hibernating, offline or reclaimed | [N34](../../../docs/servicenow/servicenow-troubleshooting.md#n34) |
| `/api/*` 403 after `/session/jwt` 200 (`Forbidden origin` or `Insufficient privileges to use`) | [N35](../../../docs/servicenow/servicenow-troubleshooting.md#n35) |
| `jwt_provider` or write-back reset after `deploy-sn.sh --update` | [N36](../../../docs/servicenow/servicenow-troubleshooting.md#n36) |
| `run-atf.sh`: `Scheduled test/suite execution is disabled` | [N37](../../../docs/servicenow/servicenow-troubleshooting.md#n37) |
| `role snc_internal not found on the instance` | [N38](../../../docs/servicenow/servicenow-troubleshooting.md#n38) |
| `POST jwt_keystore_aliases answered HTTP 403` (key size business rule) | [N10](../../../docs/servicenow/servicenow-troubleshooting.md#n10) |
| `"Snowflake Agents (x_<scope>)" already exists`, `x_<scope>.jwt_provider is empty` | [N10](../../../docs/servicenow/servicenow-troubleshooting.md#n10) |
| `cannot tell whether x_<scope> is installed`: `sys_scope` and `sys_app` both refused | [N39](../../../docs/servicenow/servicenow-troubleshooting.md#n39) |
| `hybrid` / `privatelink` failures | [SNPL1 to SNPL4](../../../docs/servicenow/servicenow-private-connectivity.md#troubleshooting), [PL1 to PL14](../../../docs/private-connectivity.md) |
