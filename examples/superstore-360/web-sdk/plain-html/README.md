# Plain HTML example

One static page, no build step. The page loads `<edge>/sdk.js`, places a
`<snowflake-agent-chat>` element and keeps a Region select in step with the agent:
- the selected region goes to the agent as page context
- a `setFilter` action on `Region` changes the select

Every other action kind is refused, and so is a filter on any other field. The panel on the
right logs each `snowflake-agent:*` event.

`serve.mjs` serves the page on `http://localhost:5180`, bound to loopback only. It also serves
`/config.json`, which tells the page the edge URL and whether to use JWT mode. In JWT mode it
also serves the dev token minter at `/dev/token`.

## Service mode (one shared identity, no sign-in)

Set `SNOWFLAKE_ACCOUNT`, `DEFAULT_AGENT_FQN` and `SNOWFLAKE_PAT` in `apps/web-sdk/.env`.
`SNOWFLAKE_PAT` must belong to a dedicated test user, and every chat runs as that user.

```bash
# terminal 1 (repo root)
examples/superstore-360/web-sdk/local-stack.sh service

# terminal 2
node examples/superstore-360/web-sdk/plain-html/serve.mjs
open http://localhost:5180
```

## Dev-JWT mode (per-user identity through External OAuth)

The dev minter plays the part of your backend: it signs a short-lived JWT for one test user.
Snowflake maps the token's `sub` to that user's `LOGIN_NAME`, and its `scp` to a role.

1. Set `WEB_SDK_JWT_ISSUER` and `WEB_SDK_JWT_AUDIENCE` in `apps/web-sdk/.env`. Any values
   work, for example `https://portal.example/agents` and `snowflake-agents`.
2. Generate the key pair. It writes `apps/web-sdk/.keys/` (gitignored) and fills
   `WEB_SDK_JWT_PUBLIC_KEY`:
   ```bash
   apps/web-sdk/scripts/dev-keygen.sh
   ```
3. Print the External OAuth integration SQL and run it as `ACCOUNTADMIN`. This creates a shared
   Snowflake object, so check with whoever owns the account first:
   ```bash
   apps/web-sdk/scripts/dev-keygen.sh --print
   ```
4. Choose the test user and role. The user needs `USAGE` on the agent and its tools:
   ```bash
   export DEV_JWT_SUBJECT=<test user LOGIN_NAME> DEV_JWT_ROLE=<role granted to that user>
   ```
5. Run:
   ```bash
   # terminal 1
   examples/superstore-360/web-sdk/local-stack.sh jwt
   # terminal 2, same shell exports as step 4
   node examples/superstore-360/web-sdk/plain-html/serve.mjs --jwt
   open http://localhost:5180
   ```

## Options

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5180` | Port for `serve.mjs` |
| `EDGE_URL` | `http://localhost:8080` | Edge that serves `/sdk.js` and `/embed/` |
| `DEV_JWT_TENANT` | unset | Adds a `tenant` claim, for edges configured with `WEB_SDK_TENANTS` |

Against a deployed edge, set `EDGE_URL` to it, and add this page's origin to the edge's
`ALLOWED_EMBED_ORIGINS`. The origin must be https unless the edge sets
`WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1`, and a deployed edge should never set it.
