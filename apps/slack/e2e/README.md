# Slack e2e

Separate from `npm test`. Only `edge-local` runs in PR CI (`npm run e2e:slack:pr`). Keys: copy `apps/slack/.env.test.example` to
`apps/slack/.env.test` (gitignored); `load-env.ts` then applies the overlay `.env.e2e.<E2E_OVERLAY|E2E_AUTH_MODE>`.

| Project | What it covers | Needs |
|---|---|---|
| `edge-local` | The real Node edge in front of a stub SPCS upstream: webhook signature, team pin, `url_verification`, edge session, `X-Agents-Session`, the service PAT, sign-in codes, boot refusals | Nothing (dummy secrets, stub SPA dist) |
| `setup` | `auth.setup.ts` signs in to `SLACK_E2E_WORKSPACE_URL` headed and saves `e2e/.auth/user.json` | A person for the emailed code (`PLAYWRIGHT_HEADED=1`) |
| `features` | Shared F1–F10 against the deployed SPA at `EDGE_PUBLIC_URL` | A deployed stack and the run agent's `capabilities.json` |
| `features-local-pat` | F1–F10 with `E2E_SLACK_LOCAL=1`: starts slack-server on :3018 and the Node edge on :5177 (F9 not applicable) | `SNOWFLAKE_ACCOUNT`, a user `SNOWFLAKE_PAT` |
| `bot` | app.slack.com DM, sign-in, `/snowflake`, the assistant pane and write-back | `setup`, a deployed stack |

Live projects (`setup`, `features`, `features-local-pat`, `bot`) touch the dev workspace and Snowflake, so ask first. Use a dev
workspace and a test user, never production.

```bash
export PATH="$(npm prefix -g)/bin:$PATH"
npm run e2e:slack:pr                                                                  # edge-local, no creds
PLAYWRIGHT_HEADED=1 npx playwright test -c apps/slack/e2e/playwright.config.ts --project=setup
npx playwright test -c apps/slack/e2e/playwright.config.ts --project=features
npx playwright test -c apps/slack/e2e/playwright.config.ts --project=bot
```

## Docs capture

`docs-capture.spec.ts` writes the screenshots in `docs/slack/images/`. Build the SPA first (`npm run build -w packages/slack`); the
`errors` project serves `packages/slack/dist` from the real Node edge. Run from the repo root:

```bash
export PATH="$(npm prefix -g)/bin:$PATH"
npx playwright test -c apps/slack/e2e/playwright.capture.config.ts --project=errors                  # mocked /api/*, no creds
npx playwright test -c apps/slack/e2e/playwright.capture.config.ts --project=setup --project=live    # dev workspace; ask first
```

- `errors` mocks `/api/*` in the browser, so each troubleshooting state is deterministic.
- `live` needs a deployed stack, the saved session and the `.env.test` conversation ids. The write-back shots need
  `SLACK_E2E_CHANNEL_ID` and `SLACK_ALLOW_WRITEBACK=1`. They turn write-back on in the DM from App Home (a channel needs a
  workspace admin), post one real message to the DM, then turn it off. The channel is only the denied target: keep it off
  `SLACK_WRITEBACK_CHANNELS`. The `bot` write-back test uses the same DM toggle.
- With the assistant view on, the app's DM tab is a thread and Slack rejects slash commands there ("not supported in
  threads"). Set `SLACK_E2E_SLASH_ID` to another DM (your self-DM) and the `bot` and `live` slash steps run there.
- The sign-in shots run only with `SLACK_CAPTURE_SIGNOUT=1`. That signs the test user out, so the user must link again afterwards.
- The write-back run records `.state/live.webm` and `.state/gif-marks.json` (`gifStart`/`gifEnd`, seconds from the start of the
  recording, and `crop`, the conversation pane as ffmpeg `W:H:X:Y`). Check the frames near the marks before you cut the GIF:
  `bash scripts/docs/video-to-gif.sh apps/slack/e2e/.state/live.webm docs/slack/images/<name>.gif --start <s> --end <e> --crop <crop>`.
- The spec replaces sender names and user mentions with "Test User", hides the avatars (except the bot's) and blanks Slack ids
  in message text. The video keeps the mask on through an init script. The sidebar is not reliably hidden, so the shots clip
  to the pane and the GIF is cropped. Review every image before you commit it.
