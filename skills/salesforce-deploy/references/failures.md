# Salesforce failure index

Match the exact message, then open the entry in
[salesforce-troubleshooting.md](../../../docs/salesforce/salesforce-troubleshooting.md) for cause and fix. Do not fix from this
table alone.

| Message or symptom | Entry |
|---|---|
| `'sf' on PATH is not the Salesforce CLI` | [S1](../../../docs/salesforce/salesforce-troubleshooting.md#s1) |
| `set SF_ORG_ALIAS in apps/salesforce/.env` | [S2](../../../docs/salesforce/salesforce-troubleshooting.md#s2) |
| `org '<alias>' is not logged in` / `is not connected`, AuthTimeoutError | [S3](../../../docs/salesforce/salesforce-troubleshooting.md#s3) |
| `docker not found`, Docker API unreachable | [S4](../../../docs/salesforce/salesforce-troubleshooting.md#s4) |
| `already exists. Drop --create` / `does not exist. First deploy: ...` | [S5](../../../docs/salesforce/salesforce-troubleshooting.md#s5) |
| `service did not reach READY`, container restarts | [S6](../../../docs/salesforce/salesforce-troubleshooting.md#s6) |
| `fill-secrets.sh` stops on a value | [S7](../../../docs/salesforce/salesforce-troubleshooting.md#s7) |
| `certificate SnowflakeAgentsCert not found` | [S8](../../../docs/salesforce/salesforce-troubleshooting.md#s8) |
| `Worker "agents-embed-salesforce" was not found` | [S9](../../../docs/salesforce/salesforce-troubleshooting.md#s9) |
| `SPCS_VPC_SERVICE_ID is unset or a placeholder` | [S10](../../../docs/salesforce/salesforce-troubleshooting.md#s10) |
| `deploy-sfdc.sh` stops on a value, deploy error, LWC1702 | [S11](../../../docs/salesforce/salesforce-troubleshooting.md#s11) |
| `The agent service refused this page (HTTP 403).` | [S12](../../../docs/salesforce/salesforce-troubleshooting.md#s12) |
| `Snowflake did not accept your Salesforce sign-in (HTTP 401).`, 390303, 390318 | [S13](../../../docs/salesforce/salesforce-troubleshooting.md#s13) |
| No answer; `390422` / `network_policy_blocked` in the service log | [S14](../../../docs/salesforce/salesforce-troubleshooting.md#s14) |
| `Salesforce could not create a sign-in token: ...` | [S15](../../../docs/salesforce/salesforce-troubleshooting.md#s15) |
| Auth mode differs (edge 409, `--live` mismatch) | [S16](../../../docs/salesforce/salesforce-troubleshooting.md#s16) |
| `Salesforce did not answer the sign-in request.`, `Not running inside Salesforce.` | [S17](../../../docs/salesforce/salesforce-troubleshooting.md#s17) |
| `The agent service is unavailable (HTTP 5xx).`, `Edge misconfigured`, Cloudflare 1016 | [S18](../../../docs/salesforce/salesforce-troubleshooting.md#s18) |
| Blank frame, `refused to connect`, CSP `connect-src` / `frame-ancestors` | [S19](../../../docs/salesforce/salesforce-troubleshooting.md#s19) |
| Old UI after a redeploy | [S20](../../../docs/salesforce/salesforce-troubleshooting.md#s20) |
| `Your session has expired. ...` | [S21](../../../docs/salesforce/salesforce-troubleshooting.md#s21) |
| `You do not have access to that resource.`, `TOOL_NOT_ACCESSIBLE` | [S22](../../../docs/salesforce/salesforce-troubleshooting.md#s22) |
| Agent list empty, wrong agent | [S23](../../../docs/salesforce/salesforce-troubleshooting.md#s23) |
| `Worker ... has no secret <KEY>`, edge drifted from `.env` | [S24](../../../docs/salesforce/salesforce-troubleshooting.md#s24) |
| `Action "<kind>" is not allowed.`, `This action is not enabled on this page.` | [S25](../../../docs/salesforce/salesforce-troubleshooting.md#s25) |
| `Write-back is disabled by the admin ceiling.` | [S26](../../../docs/salesforce/salesforce-troubleshooting.md#s26) |
| `Not applied: "<field>" can't be changed here. ...` | [S27](../../../docs/salesforce/salesforce-troubleshooting.md#s27) |
| `Not applied: there is no current record to update.` | [S28](../../../docs/salesforce/salesforce-troubleshooting.md#s28) |
| Action ran, Salesforce refused the change (validation rule, FLS) | [S29](../../../docs/salesforce/salesforce-troubleshooting.md#s29) |
| `Only https links can be opened.` / `openUrl needs a valid https URL.` | [S30](../../../docs/salesforce/salesforce-troubleshooting.md#s30) |
| Agent does not know the record's fields | [S31](../../../docs/salesforce/salesforce-troubleshooting.md#s31) |
| Component not visible, Apex access error | [S32](../../../docs/salesforce/salesforce-troubleshooting.md#s32) |
| First e2e message fails, the rest work | [S33](../../../docs/salesforce/salesforce-troubleshooting.md#s33) |
| `hybrid` / `privatelink` failures | [SFPL1 to SFPL4](../../../docs/salesforce/salesforce-private-connectivity.md#troubleshooting), [PL1 to PL14](../../../docs/private-connectivity.md) |
