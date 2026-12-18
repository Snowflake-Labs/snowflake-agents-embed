# Snowflake Agents web SDK

A JavaScript SDK (`@snowflake-agents/web-sdk`) that embeds the shared chat UI in any web page: an ISV product, an internal portal
or a plain HTML page. The SDK frames `<edge>/embed/`, which talks to an edge (Cloudflare Worker or self-hosted Node) in front of an
SPCS service. Start with the [master install guide](../install-guide.md) and its [host matrix](../install-guide.md#2-choose-your-host);
auth design is in [authentication-patterns.md](../authentication-patterns.md#web-sdk).

| Doc | Use it to |
|---|---|
| [web-sdk-install.md](web-sdk-install.md) | Install (Path A), pick auth and network modes, embed the SDK, set the write-back ceiling, add tenants, verify, operate and tear down |
| [sdk-api.md](sdk-api.md) | Use `mount()`, `<snowflake-agent-chat>` and the React wrapper; read the bridge protocol (v1) |
| [web-sdk-troubleshooting.md](web-sdk-troubleshooting.md) | Fix install and runtime errors by symptom |
| [web-sdk-private-connectivity.md](web-sdk-private-connectivity.md) | Optional `hybrid` and `privatelink` setup |

There is no Native App and no setup wizard for the web SDK: install with the scripts in `apps/web-sdk/`.

Examples: [`examples/superstore-360/web-sdk/`](../../examples/superstore-360/web-sdk/README.md) (a plain HTML page and a React
portal, with a local stack and a dev-only token minter). Client package: [`packages/web-sdk-client/`](../../packages/web-sdk-client/README.md).

Cortex Code skills: [`web-sdk-deploy`](../../skills/web-sdk-deploy/SKILL.md), [`web-sdk-deploy-edge-node`](../../skills/web-sdk-deploy-edge-node/SKILL.md) and
[`web-sdk-teardown`](../../skills/web-sdk-teardown/SKILL.md). Scripts and config: [`apps/web-sdk/`](../../apps/web-sdk/).
