# Power BI e2e (Playwright)

## Harness (every PR)

`harness/` runs offline with the root Playwright install: `npm run e2e:powerbi:pr` builds `packages/powerbi/dist-harness`
(`npm run build:powerbi:harness`: the unchanged production `visual.js` and `visual.css` plus an `index.html` sandbox document) and
runs `--project=harness`. A stale or missing build fails fast (`requireFreshHarness`).

- `harness.ts` serves a fake report page that frames the visual with `sandbox="allow-scripts ..."` (so requests carry
  `Origin: null`), stamps `visual.js` per test with the packager's `stampBundle()` (edge URL, auth mode, shared secret) and answers
  `/token/exchange`, `/session/start|poll` and `/api/*` in-process with the edge's CORS headers and session gate.
- `fakeVisualHost.ts` is the `IVisualHost` slice the visual uses (data view updates, `applyJsonFilter`, `persistProperties`,
  `launchUrl`, selection manager and id builder, `acquireAADTokenService`, tooltips, locale, palette). Every call is recorded;
  `h.hostCalls()`, `h.update()` and `h.select()` read and drive it.
- `chat.spec.ts` (H1-H5), `auth.spec.ts` (S1-S14: entra-sso, gateway, shared-secret and their 401/403/network copy),
  `writeback.spec.ts` (W1-W16, P1-P2).

## Embedded report (manual)

Not part of the root workspaces or `npm test`. Install its live-only packages separately (`npm install --prefix apps/powerbi/e2e`;
Playwright itself comes from the repo root), then the browser once: `npx playwright install chromium`.

- `global-setup.ts` publishes `report/` (PBIR) as `Snowflake Agents E2E` with the service principal
  (`PBI_TENANT_ID`, `PBI_CLIENT_ID`, `PBI_CLIENT_SECRET`, `PBI_WORKSPACE_ID` from the repo-root `.env`)
  and writes an embed token to `.state/embed.json`. `E2E_SKIP_PUBLISH=1` reuses it.
- App-owns-data embedding has no signed-in user, so the report's visual must be the `shared-secret`
  build (`POWERBI_AUTH_MODE=shared-secret bash apps/powerbi/scripts/package-visual.sh`) with
  `POWERBI_EDGE_URL` set to the same value when running Playwright. Real SSO stays a manual check.
- `mocked`: intercepts the edge origin (`/api/*`), no agent or Snowflake traffic.
  `live`: real agent, tagged `@live`.
- **Skipped by default.** Embedded private-visual rendering is not tested or supported (see `docs/powerbi/powerbi-install.md`). Set `E2E_RUN_EMBED=1` to run the specs and the publish step.
- Run: `cd apps/powerbi/e2e && npx playwright test --project=mocked`. The openUrl write-back checks live in the harness tier.

## Docs capture

`docs-capture.spec.ts` writes the screenshots in `docs/powerbi/images/` against the real app.powerbi.com UI, signed in as the
Entra test user (`ENTRA_TEST_*` in `apps/powerbi/.env.test`; `auth.setup.ts` caches `.state/pbi-user.json` for 6 hours,
`E2E_FORCE_SIGNIN=1` refreshes it). Prerequisites:

- The gateway visual (`POWERBI_VISUAL_AUTH_MODE=gateway bash apps/powerbi/scripts/package-visual.sh`) uploaded as an
  organizational visual, and `POWERBI_EDGE_URL` in `apps/powerbi/.env`.
- The Superstore 360 report published with `examples/superstore-360/powerbi/publish-report.mjs`.

Run from the repo root:

```bash
npx playwright test -c apps/powerbi/e2e/playwright.capture.config.ts --project=capture
# One group: -g "live report", -g "admin portal" or -g "error states"
```

- `live report` approves the device code at microsoft.com/device in a second tab (never screenshotted) and replaces the
  code with `ABCD1234` before the shot. It records `.state/live.webm` and `.state/gif-marks.json` for the write-back GIF.
  If the server ceiling or the agent produces no action, it replays a mocked action reply; the action still runs in
  Power BI. The GIF segment uses scripted agent replies so it has no thinking time, and the run ends by clearing the
  visual's filters (Power BI keeps them for the viewer between sessions). It also clears them before the overview shot.
- The marks are wall-clock seconds and can drift several seconds from the video timeline. Check frames near the marks
  (`ffmpeg -ss <s> -i live.webm -frames:v 1 f.png`) before cutting.
- `error states` intercepts the edge origin, so each troubleshooting error is deterministic.
- Shots are clipped below the Service top bar (tenant, account and trial banner). Review every image before committing.

GIF:

```bash
bash scripts/docs/video-to-gif.sh apps/powerbi/e2e/.state/live.webm docs/powerbi/images/powerbi-writeback.gif \
  --start <gifStart> --end <gifEnd> --crop 1532:827:68:48
```
