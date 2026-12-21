# SAP troubleshooting

| Symptom | Cause and fix |
|---|---|
| No Snowflake button in the launchpad | The user lacks `ZSFAGENTS_USER` (the plugin hides itself on a 403 from `/config`), the `Shell-plugin` catalog is not in one of their roles, or `EDGE_ORIGIN` is empty in `ZSFAGENTS_CFG`. Check `/sap/bc/zsfagents/config` in the browser. |
| Creating the catalog through `PAGE_BUILDER_CUST` fails with "Request ... is already released" | The deploy user's parameter `/UI2/WD_TRKORR_CUST` still points at a released request. Create your own customizing request and set the parameter to it (SU01 parameters or `SU3`), then retry. Restore the old value afterwards. |
| The button only appears after pasting the console snippet | The catalog is not in a role the user has, or the user did not log out and in after the role change. Check the role's Menu tab and re-run *User Comparison*. |
| The agent replies "Unable to run the command. You must specify the warehouse" | The Snowflake role `AGENTS_SAP_USER` lacks `USAGE` on the warehouse the agent runs on (`GRANT USAGE ON WAREHOUSE <WAREHOUSE> TO ROLE AGENTS_SAP_USER`, `examples/sap-s4/sql/05_grants.sql`). The panel itself works, so this looks like a data problem. |
| `/sap/bc/zsfagents/*` returns 403 | Every call needs the `X-SfAgents: 1` header and a same-origin request (`Sec-Fetch-Site: same-origin`). A plain browser address-bar visit is refused by design. |
| `/jwt` returns 500 | The PSE `ZSFAGT` is missing or the user cannot use `SSF_KRN_SIGN`. Re-run `deploy-abap.sh --create` (it creates the PSE if missing). |
| Panel is blank or "refused to connect" | The edge is not listing the SAP origin in `ALLOWED_ORIGIN` (its CSP `frame-ancestors`), or a UCON/`frame-src` policy on the SAP system blocks the edge origin. |
| Edge answers 401 on `/session/jwt` | The signing certificate is not pinned or has rotated (`setup-pse.sh --write`, then `set-edge-secrets.sh`), the JWT audience differs from `SAP_JWT_AUDIENCE`, the token's `sid`/`cli` claims do not match its `iss` (`sap:<SID>/<client>`; the shipped ABAP class always matches, so check for a modified signer), or the SAP clock is off by more than a minute. |
| Edge answers 403 on `/session/jwt` | The user has no `SAP_USER_MAP` entry and `SAP_MAP_EMAIL` is off. |
| A write is refused with 403 | Layer 1, 2 or 3 of the [ceilings](sap-install.md#7-write-back-and-the-three-ceilings) is off, or the user lacks the SAP authorization. The message names which. |
| `"can't be changed here"` or `"can't be changed on this SAP system"` | `updateField` `field` is not in `ZSFAGENTS_CFG.UPDATABLE_FIELDS`. Store the CDS name (`PurchaseOrderByCustomer`); a qualified `SalesOrder.PurchaseOrderByCustomer` is also accepted. |
| `"SAP refused the change"` / sales document in approval | SAP's own rule, not the ceiling. Changing `PurchaseOrderByCustomer` can put the order into approval, after which further changes (including undo) fail until someone processes it. See [install §7](sap-install.md#7-write-back-and-the-three-ceilings). |
| A write is refused with 409 | The request id was already used; the click is not retried automatically. |
| The deploy user cannot log in to the launchpad form | Its password is initial or the user type is dialog. Use service-type `SFA_E2E_*` users for tests. |
| `deploy-abap.sh` fails to create an object | The package or transport: use the local package `$ZSFAGENTS`, or a user allowed to create objects in `SAP_ABAP_PACKAGE`. |
| `/session/xsuaa` returns 401 | The XSUAA token fails verification: stale `SAP_XSUAA_JWKS` (run `deploy-btp.sh --refresh-keys --write`), `SAP_XSUAA_ISSUER` is not the exact `iss`, `SAP_XSUAA_AUDIENCE` is not the client id, or the approuter route does not forward the token. |
| `/session/xsuaa` returns 403 | The Work Zone user has no `SAP_USER_MAP` entry (`XSUAA/<origin>/<USER_NAME>`) and `SAP_MAP_EMAIL` is off. |
| The panel opens but a question fails; `390422` in the service log | The container calls Snowflake from the compute pool's NAT, which `AGENTS_SAP_INGRESS_POLICY` (or the mapped user's policy) does not allow. Find the /24 and add it with `set-svc-network-policy.sh --nat-cidr <cidr> --apply`: [The SPCS egress NAT](../spcs-nat.md#find-the-nat-range). Never widen a real person's policy. |
| Every chat fails with 401/403 from the ingress (`"responseType":"ERROR_UNAUTHORIZED"`) | `SPCS_PAT` expired or was revoked, or `AGENTS_SAP_USER` lost the service endpoint (for example after the role was re-created). `validate-env.sh --live` names which. Re-mint with `mint-svc-pat.sh --apply --replace`, then `set-edge-secrets.sh` and `deploy-edge.sh`. A missing endpoint: `deploy-spcs.sh --no-build` grants it again (the role-grants backup skips the app database). |
| `teardown.sh down --abap` fails on `SAP role ZSFAGENTS_USER` | By design: the script never deletes PFCG roles. Delete `ZSFAGENTS_USER` and `ZSFAGENTS_ADMIN` in PFCG (*Role > Delete*, in a transport you own), then re-run `down`. |
| Work Zone: button never appears | The plugin is not in a role assigned to the site, the user lacks the role collection, or Work Zone's origin is not in `ALLOWED_ORIGIN`. |

## SAP CAL system stopped

**Symptom.** `smoke-test.sh` reports `ICF /config did not answer (timeout ...)`, or `validate-env.sh --live` reports
`SAP system timed out at SAP_BASE_URL` or `SAP system unreachable at SAP_BASE_URL`.

**Cause.** A timeout: the CAL system accepts only allowlisted IPs and drops everything else, so this machine's egress IP is not on
the system's allowlist (a new network, VPN or office), or the appliance is suspended. *Unreachable* without a timeout (DNS, TLS,
connection refused) points at `SAP_BASE_URL` itself.

**Fix.** Add your current egress IP to the instance's allowlist (the cloud security group the CAL instance uses for its HTTPS
port), or in the SAP CAL console (cal.sap.com, *Instances*, *Activate*) start the instance and wait until the launchpad answers.
Suspend it there when done: CAL bills while it runs. The repo has no script for either.

**Verify.** `curl -sk -o /dev/null -w '%{http_code}' "$SAP_BASE_URL/sap/bc/zsfagents/config?sap-client=$SAP_CLIENT"` prints `401`.

## What the errors look like

| Panel message | Image |
|---|---|
| Snowflake did not accept the SAP sign-in (session 401) | ![Could not connect: the agent service did not accept your SAP sign-in](images/sap-error-sign-in.png) |
| The edge refused this SAP system (session 403, `ALLOWED_ORIGIN`) | ![The edge refused this SAP system](images/sap-error-system-refused.png) |
| The ABAP service could not sign a token (`/jwt`, PSE) | ![The SAP system could not create a sign-in token](images/sap-error-jwt.png) |
| A write-back kind outside the ceiling | ![Action addNote is not allowed](images/sap-error-writeback-denied.png) |
