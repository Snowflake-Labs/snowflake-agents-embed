# Web SDK failure index

Match the exact message, then open the entry in
[web-sdk-troubleshooting.md](../../../docs/web-sdk/web-sdk-troubleshooting.md) for cause and fix. Do not fix from this table
alone.

| Message or symptom | Entry |
|---|---|
| `docker not found on PATH`, `snow (Snowflake CLI) not found on PATH`, `openssl not found on PATH` | [W1](../../../docs/web-sdk/web-sdk-troubleshooting.md#w1) |
| `validate-env.sh failed` | [W2](../../../docs/web-sdk/web-sdk-troubleshooting.md#w2) |
| `already exists. Drop --create` / `does not exist. First deploy: deploy-spcs.sh --create` | [W3](../../../docs/web-sdk/web-sdk-troubleshooting.md#w3) |
| `service did not reach READY within ...s`, container restarts | [W4](../../../docs/web-sdk/web-sdk-troubleshooting.md#w4) |
| `fill-secrets.sh` stops on a value | [W5](../../../docs/web-sdk/web-sdk-troubleshooting.md#w5) |
| `Edge misconfigured: <reason>`, Node edge exits at start | [W6](../../../docs/web-sdk/web-sdk-troubleshooting.md#w6) |
| `Worker "agents-embed-web-sdk" was not found ...` | [W7](../../../docs/web-sdk/web-sdk-troubleshooting.md#w7) |
| `SPCS_VPC_SERVICE_ID is unset or a placeholder` | [W8](../../../docs/web-sdk/web-sdk-troubleshooting.md#w8) |
| `could not fetch https://www.cloudflare.com/ips-v4`, `Cloudflare IP list is empty` | [W9](../../../docs/web-sdk/web-sdk-troubleshooting.md#w9) |
| `... exists; pass --force to replace it` (`dev-keygen.sh`) | [W10](../../../docs/web-sdk/web-sdk-troubleshooting.md#w10) |
| `down removes live resources; review plan, then re-run with --yes`, `teardown incomplete` | [W11](../../../docs/web-sdk/web-sdk-troubleshooting.md#w11) |
| Blank frame, `refused to connect`, `The agent chat did not load. ...`, CSP `frame-ancestors` | [W12](../../../docs/web-sdk/web-sdk-troubleshooting.md#w12) |
| `The agent service refused this page (HTTP 403).` | [W13](../../../docs/web-sdk/web-sdk-troubleshooting.md#w13) |
| `The agent service did not accept your sign-in token (HTTP 401).`, 390303, 390318 | [W14](../../../docs/web-sdk/web-sdk-troubleshooting.md#w14) |
| Sign-in works, every chat says `Your session has expired. ...` | [W15](../../../docs/web-sdk/web-sdk-troubleshooting.md#w15) |
| `The agent service is not set up for this sign-in method (HTTP 409).` | [W16](../../../docs/web-sdk/web-sdk-troubleshooting.md#w16) |
| `The agent service is unavailable (HTTP 5xx).`, JWKS 503, Cloudflare 1016 | [W17](../../../docs/web-sdk/web-sdk-troubleshooting.md#w17) |
| `This token is not valid for a configured tenant.`, `Token is not valid for this tenant or origin` | [W18](../../../docs/web-sdk/web-sdk-troubleshooting.md#w18) |
| No answer; `390422` / `network_policy_blocked` in the service log | [W19](../../../docs/web-sdk/web-sdk-troubleshooting.md#w19) |
| `You do not have access to that resource.`, `TOOL_NOT_ACCESSIBLE` | [W20](../../../docs/web-sdk/web-sdk-troubleshooting.md#w20) |
| Agent list empty, wrong agent | [W21](../../../docs/web-sdk/web-sdk-troubleshooting.md#w21) |
| `This page did not configure sign-in for the agent.`, `This page could not get a sign-in token: ...`, `The page did not answer the sign-in request.` | [W22](../../../docs/web-sdk/web-sdk-troubleshooting.md#w22) |
| `Not applied: ...` on an action chip, no chip, `Already applied.` | [W23](../../../docs/web-sdk/web-sdk-troubleshooting.md#w23) |
| Edge drifted from `.env` (`--live` mismatch, missing Worker secret) | [W24](../../../docs/web-sdk/web-sdk-troubleshooting.md#w24) |
| `mount()`, `setContext()` or the element throws | [W25](../../../docs/web-sdk/web-sdk-troubleshooting.md#w25) |
| Works in Chrome and Safari, fails in Firefox | [W26](../../../docs/web-sdk/web-sdk-troubleshooting.md#w26) |
| Microphone button missing, dictation fails | [W27](../../../docs/web-sdk/web-sdk-troubleshooting.md#w27) |
| Old UI or old `/sdk.js` after a redeploy | [W28](../../../docs/web-sdk/web-sdk-troubleshooting.md#w28) |
| `Edge misconfigured` (500) on every route in privatelink | [W29](../../../docs/web-sdk/web-sdk-troubleshooting.md#w29) |
| `hybrid` / `privatelink` failures | [WSPL1 to WSPL4](../../../docs/web-sdk/web-sdk-private-connectivity.md#troubleshooting), [PL1 to PL14](../../../docs/private-connectivity.md) |
