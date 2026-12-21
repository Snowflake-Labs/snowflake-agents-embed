# Snowflake Agents for Teams

Teams bot and tab for a Cortex agent. Start with the [master install guide](../install-guide.md) and its [host matrix](../install-guide.md#2-choose-your-host); auth design is in
[authentication-patterns.md](../authentication-patterns.md).

| Doc | Use it to |
|---|---|
| [teams-install.md](teams-install.md) | Install (Path A): SPCS service, edge Worker and Teams app; auth and network modes, verify, operate, tear down, Pages-to-Worker cutover |
| [teams-native-app.md](teams-native-app.md) | Package or install the Native App (Path B) with the Streamlit wizard |
| [teams-private-connectivity.md](teams-private-connectivity.md) | Add `hybrid` or `privatelink` network modes |
| [teams-troubleshooting.md](teams-troubleshooting.md) | Fix install and runtime errors by symptom |

Screenshots live in [`images/`](images/). Cortex Code skills: [`teams-deploy`](../../skills/teams-deploy/SKILL.md),
[`teams-deploy-edge-node`](../../skills/teams-deploy-edge-node/SKILL.md) and [`teams-teardown`](../../skills/teams-teardown/SKILL.md). Scripts and config: [`apps/teams/`](../../apps/teams/).
