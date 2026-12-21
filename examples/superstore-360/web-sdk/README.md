# Superstore 360 web SDK examples

Two pages that embed `SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT` with `@snowflake-agents/web-sdk`:

| Example | What it shows |
|---|---|
| [`plain-html/`](plain-html/README.md) | `<script src="<edge>/sdk.js">` and the `<snowflake-agent-chat>` element. A Region select sent as context, and a `setFilter` action handler |
| [`react-portal/`](#react-portal) | Vite and React with `<SnowflakeAgentChat>` from `@snowflake-agents/web-sdk/react`. It shows a local orders table built from `../data/orders.csv`. Region and segment filters go to the agent as context, along with the visible totals and the open order. It handles `setFilter` (eq, in, range and clear on any column) and `custom:open-order` |

Also here:
- `demo-worker/`: an Access-gated Cloudflare Worker that hosts the React portal against a deployed edge (see below)
- `local-stack.sh`: runs the web-sdk server and the Node edge on loopback
- `dev-minter.mjs`: a dev-only embedder token endpoint that both examples share

See [`docs/web-sdk/`](../../../docs/web-sdk/README.md) for the SDK API and production installs.

## Prerequisites

- **The agent.** Run `examples/superstore-360/run-all.sh` first; see [the Superstore README](../README.md).
- **Node 22**, plus `npm ci` at the repo root.
- **`apps/web-sdk/.env`**, copied from `.env.example`. `local-stack.sh` reads only that file.
  It needs:
  - `SNOWFLAKE_ACCOUNT`
  - `DEFAULT_AGENT_FQN=SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT`
  - service mode: `SNOWFLAKE_PAT`
  - JWT mode: `WEB_SDK_JWT_*`

## The local stack

```bash
examples/superstore-360/web-sdk/local-stack.sh service   # or: jwt
```

It runs two processes:
- the server on `127.0.0.1:3000`
- the edge on `http://localhost:8080`, which serves `/sdk.js`, `/embed/`, `/session/*` and `/api/*`

The first run builds the SDK, the embed SPA and the edge assets. Session secrets are generated
fresh on every run and are never written to disk. The edge accepts any `http://localhost` page
as an embedder (`WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1`); a deployed edge must never set that.

| Mode | Server | Edge | Identity |
|---|---|---|---|
| `service` | `local-pat` | `pat` | Every chat runs as the `SNOWFLAKE_PAT` user, with no per-user history |
| `jwt` | `embedder-jwt` | `embedder-jwt` | Each page's token, from the dev minter, through Snowflake External OAuth |

The JWT setup (`dev-keygen.sh`, the External OAuth integration, `DEV_JWT_SUBJECT` and
`DEV_JWT_ROLE`) is in [`plain-html/README.md`](plain-html/README.md#dev-jwt-mode-per-user-identity-through-external-oauth).

## Write-back is default-deny

An action runs only when two lists both include it:
1. the server's ceiling, `WEB_SDK_ACTION_CEILING` (`local-stack.sh` defaults it to `setFilter,custom:open-order`)
2. the page's `allowedActions`

Each action runs once. The page's handler decides what to do and returns `{ ok, message }`,
which the chat shows. The SDK never navigates or changes the page by itself.

## react-portal

```bash
cd examples/superstore-360/web-sdk/react-portal
npm install
npx vite                    # service mode
VITE_DEV_JWT=1 npx vite     # JWT mode: also export DEV_JWT_SUBJECT and DEV_JWT_ROLE
open http://localhost:5181
```

`@snowflake-agents/web-sdk` comes from `packages/web-sdk-client` as a `file:` dependency, so
build it first with `npm run build:web-sdk:sdk` (`local-stack.sh` also builds it).
Set `VITE_EDGE_URL` to use another edge.

Try these questions:
- "Show me only the South region"
- "Filter to orders with sales between 500 and 1000"
- "Open the largest Technology order"

## Hosted demo (Cloudflare Worker behind Access)

`demo-worker/` serves the React portal from a stable `workers.dev` origin and frames your **deployed** edge, so you can try it in a
browser with no local stack and no VPN. It is for you and the people you invite, not a production pattern.

- `GET /dev/token` signs a JWT for one fixed user (`DEMO_SUBJECT`, `DEMO_ROLE` Worker vars, never read from the request).
- Every route requires a valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`, checked against `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`); without one the Worker returns 403. Access itself redirects to login first.

Set up once:
1. Zero Trust: create a self-hosted Access application for `<worker>.<account>.workers.dev` with an Allow policy for the emails you choose.
   Copy `demo-worker/wrangler.jsonc` to `demo-worker/wrangler.local.jsonc` (gitignored) and replace the `REPLACE_*` vars there with your edge
   origin, team domain and AUD tag. Until they are set, every route returns 403.
2. Push the signing key and claims as Worker secrets (never in git): `WEB_SDK_JWT_PRIVATE_KEY`, `WEB_SDK_JWT_ISSUER`, `WEB_SDK_JWT_AUDIENCE`. The key must match the public key the edge trusts (`WEB_SDK_JWT_PUBLIC_KEY`).
3. Add the Worker's origin to the edge's `ALLOWED_EMBED_ORIGINS` and run `bash apps/web-sdk/scripts/set-edge-secrets.sh`.
4. `cd demo-worker && npm install && EDGE_URL=https://<your-web-sdk-edge> npm run deploy -- -c wrangler.local.jsonc` (builds
   `../react-portal` against `EDGE_URL`, then `wrangler deploy`).

That key is an admin credential for the External OAuth integration: the Worker pins the subject and sits behind Access, but prefer a dedicated demo key pair.
Tear down with `wrangler delete`, delete the Access application, and drop the origin from `ALLOWED_EMBED_ORIGINS`.

## The dev minter is dev only

`dev-minter.mjs` signs any `sub` you give it with a key on your disk, so treat that key as an
admin credential. It refuses:
- `NODE_ENV=production`
- a non-loopback bind
- cross-site requests

It is mounted only under `vite serve`. A production build contains neither the minter nor the
`/dev/token` call.

In production, your backend signs the token for the user who is signed in, with your own key.
Return it from `getToken` (React and `mount()`) or `tokenProvider` (the element).
