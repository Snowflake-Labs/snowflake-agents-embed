# Snowflake Agents for SAP (Unofficial)

Snowflake Cortex agents inside the SAP Fiori launchpad of an S/4HANA system (2023 and later, on-premise or RISE private
cloud). A **Snowflake** button sits in the launchpad header next to Joule and opens the chat in a docked panel. The agent
sees the record the user has open, answers across SAP and non-SAP data, and can act in SAP under the user's own
authorizations after a Confirm click. Joule is not replaced or hidden.

An SAP-side UI5 shell plugin frames the shared chat UI served by the edge at `/embed/`; an SPCS service sits behind the
edge. Start with the [master install guide](../install-guide.md); auth design is in
[authentication-patterns.md](../authentication-patterns.md#sap).

| Doc | Use it to |
|---|---|
| [sap-install.md](sap-install.md) | Install (Path A), register the plugin, pick auth and network modes, set the write-back ceiling, verify, operate and tear down |
| [sap-troubleshooting.md](sap-troubleshooting.md) | Fix install and runtime errors by symptom |
| [sap-versions.md](sap-versions.md) | Supported versions and the results of the spikes on the test system |

There is no Native App and no setup wizard for SAP: install with the scripts in `apps/sap/`. The ABAP package, the UI5
plugin and the object page section are in `apps/sap/abap/`.

## Status

| Surface | State |
|---|---|
| Fiori launchpad header button and panel | Built and live-tested on a CAL S/4HANA 2025 system with the real edge, SPCS service and a Cortex agent (the live chat spec passes) |
| Write-back (`addNote`, `createDraft`, `updateField`) | Live-tested on real SAP data: `addNote` and `createDraft` (a real requisition) pass; `updateField` set and read back once, see the note in [sap-install.md](sap-install.md#7-write-back-and-the-three-ceilings) about approval rules |
| Fiori elements object page section | On `SalesOrder-display` the plugin docks chat under SAP GUI for HTML (VA03); a Fiori elements `ObjectPageSection` is used when that layout exists. A host-app manifest using `ChatSection` was not tried |
| SAP GUI (HTML viewer) | The service side is live-tested (launch code, redeem, events); the report has not run in a real SAP GUI window |
| SAP Build Work Zone (BTP) | Built; the MTA builds with `mbt`; **not live-tested**: no BTP account was available (the BTP trial was offline on 2026-12-10), so `deploy-btp.sh`, `/session/xsuaa` against a real XSUAA token and the Content Manager steps are unverified. Navigation only |

Not supported: S/4HANA Public Cloud, ECC, SAP GUI for HTML.
