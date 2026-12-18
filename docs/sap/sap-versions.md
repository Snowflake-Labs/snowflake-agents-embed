# SAP versions and spike results

Supported targets: S/4HANA 2023 and later (on-premise or RISE private cloud), SAPUI5 1.120 and 1.136 LTS.
Not supported in v1: S/4HANA Public Cloud, ECC, SAP GUI for HTML.

## Test system

CAL appliance, S/4HANA 2025 FPS01 (SAP_BASIS 816), client 100, SAPUI5 and `sap.ushell` 1.136.16. The 1.120 line is
documented from SAP's release notes only and is not live-tested.

## Spike results

| Spike | Result |
|---|---|
| RS256 signing in ABAP | **Works.** `SSF_KRN_SIGN` with `SSFTOOLKIT=SAPSECULIB`, `STR_FORMAT=PKCS1-V1.5`, `B_DETACHED=X`, `STR_HASHALG=SHA256`, `IO_SPEC=T` over the JWT signing input returns a 256-byte raw signature that `openssl dgst -sha256 -verify` accepts against the PSE certificate. `PKCS7` returns crc 12 (unsupported here): use `PKCS1-V1.5`. |
| PSE creation | **Works without GUI.** `NEW cl_abap_pse( iv_subject, iv_algorithm = 'R', iv_key_length = 2048 )`, then `create_key_pair` and `save( iv_context = 'SSFA', iv_application = 'ZSFAGT', iv_generate_application = abap_true )`. The constructor with `iv_application` of an unknown application raises "Unknown application", so only pass it with `iv_load_from_db`. Certificate is read back with `get_own_certificate`. |
| `SSF_GET_PARAMETER` | Returns the SSF application's toolkit, profile and defaults (`PKCS7`, `SHA1`); override the format and hash in the `SSF_KRN_SIGN` call. |
| EML and BAPIs | `I_SALESORDERTP`, `I_PURCHASEREQUISITIONTP`, `BAPI_PR_CREATE` and `BAPI_SALESORDER_CHANGE` exist on 816. Behaviour not yet exercised. |
| FLP framing CSP | **None on the authenticated launchpad.** The documents served after logon carry no `Content-Security-Policy` header (only the logon page sends `default-src 'self'`; an unauthenticated probe sees that one). So `frame-src` is open on this system. A system with UCON or a `frame-src` header still needs the edge origin on its allowlist; the install doc covers it. |
| UI5 repository upload | The ABAP repository OData service `/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV` deploys the app as BSP `ZSFAGENTS_UI` (served at `/sap/bc/ui5_ui5/sap/zsfagents_ui/`). It rejects `.svg` ("Type of file is unknown") even with `.Ui5RepositoryTextFiles`, so the icon is a PNG. |
| Plugin registration | A launchpad loads a shell plugin from a `Shell-plugin` target mapping in a catalog assigned to the user's role (`/UI2/CL_TM_API_PB->get_my_plugins_data`). The catalog APIs (`PAGE_BUILDER_CUST` OData, `/UI2/CL_PB_API_CATALOG_PUB`) write customizing and need a transport request, so registration is a documented admin step, not a script. **Live-tested:** with a Customizing request in `/UI2/WD_TRKORR_CUST`, `PAGE_BUILDER_CUST` created the catalog (`POST /Catalogs`) and the target mapping (`POST /PageChipInstances`, chip `X-SAP-UI2-CHIP:/UI2/ACTION`, `Shell-plugin`, SAPUI5 component `zsfagents.ui`). Adding the catalog to the role in PFCG (Menu tab, *Launchpad Catalog*) and generating the profile made the button appear at the next logon, with no console step. A released request left in that user parameter fails the call with "Request ... is already released". |
| Test users | `BAPI_USER_CREATE1` users must be type S (service) to skip the forced password change, and names are at most 12 characters. The deploy user's password is initial: do not use it for form logon. |
| `sap.ushell` Extension service | `createHeaderItem` and `addHeaderEndItem` are both present in 1.136.16. The 1.120 fallback (`addHeaderEndItem` plus a dialog) stays documented, not live-tested. |
| DCL for a restricted user | **Works.** `/context` for a sales order returns field values for `SFA_E2E_AGT` (full authorizations) and none for `SFA_E2E_UNM` (the role, but no sales authorization): the released CDS view's DCL applies to the dynamic read. Live spec: `writeback.spec.ts`. |

## SAP GUI

Run on the CAL system (S/4HANA 2025, client 100). Test users are service users, so this is the whole of what was exercised:

| Check | Result |
|---|---|
| Report `ZSFAGENTS_GUI`, transaction, classes, anonymous node `/sap/bc/zsfagents_gui` | Created and activated (report compiles against `CL_GUI_HTML_VIEWER`, `CL_GUI_DOCKING_CONTAINER`) |
| Anonymous logon of the node | Works with `set_logon_data( url = '/sap/bc/zsfagents_gui', hostname = 'DEFAULT_HOST', icf_obligate_user = 'X' )`; without `url`/`hostname` the call returns rc 0 but stores nothing |
| Anonymous service user needs `S_PSE_ADM` to sign | Yes, so signing moved into the user's own GUI session (`jwt` event); the service user has no profile |
| Launch code | Redeems once; a second use gives 410; an unknown code 403; an expired code 410 (waited 63 s over HTTP); a user without `ZSFAGENTS_USER` cannot get one (403) |
| Session token | Opens only the GUI routes; a made-up token gives 401, a missing `X-SfAgents` header 403; there is no `jwt` route on the anonymous node |
| Events in the user session (ABAP run as the deploy user) | `jwt` returns a signed token; `context` reads sales order 3974 under the user's authorizations; the mailbox answers once; `addNote` is refused while not enabled; a repeated request id gives 409; `openUrl` refuses http and hands https to the front end |
| **Not tested** | The report in a real SAP GUI for Windows window: `CL_GUI_HTML_VIEWER` rendering the page in WebView2, `SAPEVENT` delivery from the page's form POST (`postdata` shape and size), the docking container on the selection screen, and `cl_gui_cfw=>dispatch` on `AT USER-COMMAND`. These need the Win3 jump host and are the first things to verify there. The browser control must accept the CSP page, `frame-src` to the edge, and the self-signed certificate. |
| EML on the 2025 release | `MODIFY ENTITIES OF i_salesordertp` works for `PurchaseOrderByCustomer`. `i_purchaserequisitiontp` creates a real requisition; the number is only available inside `COMMIT ENTITIES BEGIN ... END` (`CONVERT KEY` outside it dumps with "not allowed with this status"). RAP messages are read from `reported`. |
| Approval rules | Changing the customer reference of sales order 3974 set its approval status to `A`, after which SAP refused all changes ("Sales document is in approval"). The ICF service returns SAP's message instead of a generic refusal. |
| Node edge | Run locally with the same env as the Worker (`node --env-file=apps/sap/.env --import tsx packages/sap-edge/src/node/server.ts`), it verified the live ABAP JWT, minted the session and reached SPCS and Snowflake (`/api/config`, `/api/agents` 200). It was not driven from the launchpad: Chromium showed a blank panel for an `http://localhost` frame inside the https launchpad, so a browser run needs the Node edge behind TLS. |
