# web-sdk e2e

| Project | What runs | Needs |
|---|---|---|
| `harness` | The real SPA build (`packages/web-sdk/dist`) at a fake edge origin under `/embed/`, framed by the real UMD SDK (`packages/web-sdk-client/dist/sdk.js`) on a fake embedder page at a second origin. `/session/*` and `/api/*` are answered in-process. | `npm run build:web-sdk:harness` |
| `edge-local` | The real Node edge (`packages/web-sdk-edge/src/node/server.ts`) in front of a stub SPCS upstream, serving the same builds from a temp directory. HTTP only. | `npm run build:web-sdk:harness` |

Neither project uses credentials or touches Snowflake or Cloudflare. Both run on every PR:

```
npm run build:web-sdk:harness
npm run e2e:web-sdk:pr
```

## Cases

- **Harness: handshake and sign-in (`harness/chat.spec.ts`, H1–H11)**
  - The `/embed/?po=` iframe and the nonce handshake.
  - `getToken` over the bridge, and a mint bound to the parent origin.
  - The sign-in copy shown for 403 (parent not allowed), 401, a provider that throws, and a missing provider.
  - `/embed/` opened outside the SDK refuses to start.
  - A 401 re-mints with a fresh token.
  - Page context is fenced as untrusted, and `setContext` updates it.
  - The page-context switch.
  - Service and OIDC mint routes.
- **Harness: write-back (`harness/actions.spec.ts`, A1–A8)**
  - A `web-action` fence runs once, through `onAction`.
  - The effective set is the server ceiling ∩ `allowedActions`.
  - `openUrl` accepts https only.
  - Refusal messages from the page are shown.
  - `custom:<name>` payloads.
  - The `[Page actions]` preamble.
- **edge-local (`edge-local/edge-local.spec.ts`, E1–E8)**
  - CSP `frame-ancestors` on `/embed/`; `/sdk.js` is public and cannot be framed; other paths return 404.
  - `/session/info`.
  - Mint admission: same-origin only, an allowed parent origin, the right mode, and the body cap.
  - JWT issuer, audience, TTL, expiry and replay checks.
  - Upstream headers: the user token is forwarded, the PAT stays server-side, and client-sent `X-Agents-*` headers are stripped.
  - Session origin binding.
  - The service-mode shared secret.
  - The edge refuses to boot on an unsafe config.

Reports land in `apps/web-sdk/e2e/results/` (gitignored).

## Live (`live/`, never on PRs)

`live/chat-live.spec.ts` and `live/writeback-live.spec.ts` run the real agent behind a deployed edge. Playwright
serves the embedding page on `WEB_SDK_E2E_EMBED_ORIGIN` (default `https://embedder-e2e.example.com`, routed in the
test, never resolved). The page loads the edge's real `/sdk.js` and mounts against it.

| Mode | `getToken` |
|---|---|
| `embedder-jwt` | The page fetches `/dev/token` from its own origin; the test signs a fresh RS256 JWT (new `jti`) with `WEB_SDK_E2E_JWT_PRIVATE_KEY_FILE`, for `WEB_SDK_E2E_SUBJECT` and `WEB_SDK_E2E_ROLE` |
| `oidc` | Returns `WEB_SDK_E2E_OIDC_TOKEN`. Skipped when it is unset |
| `keypair-service`, `pat` | None |

The write-back spec needs `setFilter` in the run server's `WEB_SDK_ACTION_CEILING`. When the agent answers in prose
instead of proposing an action, it records a `cap-skip`. `onAction` only records the action.

### `run-cycle.sh`

```
bash apps/web-sdk/e2e/run-cycle.sh <mode> [--run ID] [--teardown] [--yes] [-c <conn>] [--dry-run]
```

It runs `fill-secrets --apply`, `deploy-spcs`, `set-edge-secrets`, `deploy-edge`, `smoke-test` and the live project
against the overlay `apps/web-sdk/.env.e2e.<mode>[-<run>]`, with the names from `scripts/lib/e2e-names.sh`. It
refuses the shared install's names. The overlay must set:

- `EDGE_WORKER_NAME` to the run Worker (`agents-embed-web-sdk-<slug>`)
- `WEB_SDK_AUTH_MODE` to the mode
- `SPCS_BASE` and `WEB_SDK_EDGE_URL`, both different from `apps/web-sdk/.env`
- `ALLOWED_EMBED_ORIGINS` including the embedder origin, and never `WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1`

`deploy-spcs.sh` only updates a service, so create the run service once first:
`ENV_FILE=<overlay> SERVICE=<service> SECRET_SCHEMA=<schema> apps/web-sdk/scripts/deploy-spcs.sh --create`.
Without `--yes` it prints the plan and exits. `--teardown` runs `teardown.sh <mode> down`, then `plan --verify`.

This touches shared Snowflake and Cloudflare, so ask before running it. In the maintainers' internal repo (the live e2e
workflows are not published to Snowflake-Labs), the `web_sdk` job in `.github/workflows/e2e-deploy-cycle.yml` runs it against the long-lived per-mode stacks (environment
`web-sdk-e2e-deploy`, secrets `WEB_SDK_E2E_ENV`, `WEB_SDK_E2E_ENV_TEST`, `WEB_SDK_E2E_OVERLAY_<MODE>` and
`WEB_SDK_E2E_JWT_PRIVATE_KEY`). It tears down only with `web_sdk_teardown`.
