# Snowflake Agents for Slack

Slack app (DMs, @mentions, the assistant pane, App Home, `/snowflake`, a message shortcut and link unfurls) plus a web chat SPA served by the edge.
Start with the [master install guide](../install-guide.md) and its [host matrix](../install-guide.md#2-choose-your-host); auth design is in
[authentication-patterns.md](../authentication-patterns.md).

| Doc | Use it to |
|---|---|
| [slack-install.md](slack-install.md) | Install (Path A), create the Slack app, choose auth and network modes, set the write-back ceiling, verify, operate and tear down; self-host the Node edge and run Socket Mode dev (appendices) |
| [slack-private-connectivity.md](slack-private-connectivity.md) | Reach SPCS over the private ingress (`hybrid`, `privatelink`); Slack deltas on the shared guide |
| [slack-architecture.md](slack-architecture.md) | Read the edge to server contract, the account link, the edge session, state, write-back and rendering |
| [slack-troubleshooting.md](slack-troubleshooting.md) | Fix install and runtime errors by symptom |

There is no Native App (Path B) for Slack. Cortex Code skills: [`slack-deploy`](../../skills/slack-deploy/SKILL.md),
[`slack-deploy-edge-node`](../../skills/slack-deploy-edge-node/SKILL.md) and [`slack-teardown`](../../skills/slack-teardown/SKILL.md). Scripts and config: [`apps/slack/`](../../apps/slack/).

## Regenerating the images

The images in [`images/`](images/) come from `apps/slack/e2e/docs-capture.spec.ts`. Run from the repo root:

```bash
npm run build -w packages/slack
npx playwright test -c apps/slack/e2e/playwright.capture.config.ts --project=errors   # offline, no credentials
npx playwright test -c apps/slack/e2e/playwright.capture.config.ts --project=live     # dev workspace; ask first
```

`errors` renders the error screens (`slack-error-agent-forbidden.png`, `slack-error-network-policy.png`) from stubbed
responses. `live` drives app.slack.com with the saved session from the `setup` project and posts to the shared dev workspace
and Snowflake, so ask before you run it. Its write-back captures need `SLACK_ALLOW_WRITEBACK=1` on the service and
`SLACK_E2E_CHANNEL_ID` in `apps/slack/.env.test`. They turn on write-back in the DM from App Home, post one message there, ask
for a post to `SLACK_E2E_CHANNEL_ID` (not on `SLACK_WRITEBACK_CHANNELS`, so it is refused), and turn write-back off again.
`slack-link-complete.png` renders offline from the edge's page template.

The sign-in prompt and not-linked captures (`slack-signin.png`, `slack-error-not-linked.png`) run only with
`SLACK_CAPTURE_SIGNOUT=1`. That run signs the test user out of Snowflake; link the account again afterwards.

`live` saves the video to `apps/slack/e2e/.state/live.webm` and the GIF window to `apps/slack/e2e/.state/gif-marks.json`. Turn
it into the GIF with the `gifStart`, `gifEnd` and `crop` values (needs ffmpeg). `crop` is the conversation pane, so the
sidebar with the workspace and people's names stays out:

```bash
bash scripts/docs/video-to-gif.sh apps/slack/e2e/.state/live.webm docs/slack/images/slack-writeback.gif \
  --start <gifStart> --end <gifEnd> --crop <crop> --speed 3 --width 900 --fps 10
```

The capture masks people's names and avatars, but review every image and the GIF before you commit them: no unmasked
workspace, channel or user ids, emails, account URLs or tokens.
