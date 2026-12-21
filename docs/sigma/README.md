# Snowflake Agents for Sigma Computing (Unofficial)

A Cortex agent chat that runs as a Sigma Computing workbook plugin. It reads the data of one workbook element, answers questions about it,
and (when an admin allows it) sets or clears Sigma controls from the answer. The plugin is a React SPA served by an edge Worker and
framed by Sigma; chat runs through an SPCS backend to Cortex.

This is an unofficial community integration, not a Snowflake or Sigma product.

## Docs

| Doc | Use it for |
|---|---|
| [sigma-install.md](sigma-install.md) | Install, auth modes, edge session, network policies, admin ceiling, verify, operations, tear down |
| [sigma-troubleshooting.md](sigma-troubleshooting.md) | Symptom-driven fixes for install and runtime errors |
| [sigma-private-connectivity.md](sigma-private-connectivity.md) | Sigma deltas on top of the shared private connectivity guide (`hybrid`, `privatelink`) |

Shared guides: [install-guide.md](../install-guide.md) (with the [host matrix](../install-guide.md#2-choose-your-host)),
[authentication-patterns.md](../authentication-patterns.md), [private-connectivity.md](../private-connectivity.md),
[adding-a-host.md](../adding-a-host.md). Scripts and e2e entry points: [apps/sigma/README.md](../../apps/sigma/README.md).

**Native App: not supported.** Sigma installs only as Path A (SPCS + edge) with the scripts in `apps/sigma/`; there is no setup wizard.

Screenshots in [`images/`](images/) are produced by `apps/sigma/e2e/docs-capture.spec.ts` against a live Sigma test workbook, with tenant
identifiers masked ([sigma-install.md Appendix B](sigma-install.md#appendix-b-e2e-and-docs-capture)). Error-state shots come from routes
mocked on the edge origin, not from a broken install.

## What differs from the other hosts

- **No Sigma credentials in the repo.** Sigma has no workbook file format to commit and no REST client in v1. The scripts never modify
  Sigma. You register the plugin, build the test workbook and save a browser session by hand; the scripts print the step and wait.
- **No host identity.** Sigma gives the plugin no signed user identity. `CurrentUserEmail()` is a hint only. In `external-oauth` the Entra
  sign-in is the proof of identity; in the service modes the edge session proves only the origin gate.
- **Iframe plugin.** The edge sends `frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com` (override with
  `SIGMA_FRAME_ANCESTORS`). Sign-in runs in a popup; users must allow popups for the edge origin.
- **No package step.** There is no `.trex` or `.pbiviz`. You register the edge URL as a custom plugin in Administration.

## Skills

Cortex Code operators: [`sigma-deploy`](../../skills/sigma-deploy/SKILL.md), [`sigma-deploy-edge-node`](../../skills/sigma-deploy-edge-node/SKILL.md)
and [`sigma-teardown`](../../skills/sigma-teardown/SKILL.md). Each asks before touching shared Snowflake, Cloudflare or Sigma, and the
user does the Sigma manual steps.
