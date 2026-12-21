# Snowflake Agents for Tableau

Dashboard extension for Tableau Cloud, Server and Desktop. Start with the [master install guide](../install-guide.md) and its [host matrix](../install-guide.md#2-choose-your-host); auth design is in
[authentication-patterns.md](../authentication-patterns.md).

| Doc | Use it to |
|---|---|
| [tableau-install.md](tableau-install.md) | Install (Path A), add the `.trex` extension, choose auth and network modes, set the admin ceiling, verify, operate and tear down |
| [tableau-native-app.md](tableau-native-app.md) | Install as a Snowflake Native App (Path B): provider, listing, consumer, wizard, failures TBN1-6 |
| [tableau-private-connectivity.md](tableau-private-connectivity.md) | Optional `hybrid` / `privatelink` modes for Tableau (shared guide: [private-connectivity.md](../private-connectivity.md)) |
| [tableau-troubleshooting.md](tableau-troubleshooting.md) | Fix install and runtime errors by symptom |

Screenshots live in [`images/`](images/). Cortex Code skills: [`tableau-deploy`](../../skills/tableau-deploy/SKILL.md),
[`tableau-deploy-edge-node`](../../skills/tableau-deploy-edge-node/SKILL.md) and [`tableau-teardown`](../../skills/tableau-teardown/SKILL.md). Scripts and config: [`apps/tableau/`](../../apps/tableau/).
