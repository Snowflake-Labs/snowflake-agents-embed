# Snowflake Agents for Tableau (Unofficial)

Tableau dashboard extension that embeds Cortex agent chat. Targets Tableau Cloud,
Server, and Desktop.

See [docs/tableau/tableau-install.md](../../docs/tableau/tableau-install.md) for Cloud / Server /
Desktop install, auth modes, PrivateLink, and the admin ceiling. A sample workbook on
the Superstore 360 data is in
[examples/superstore-360/tableau](../../examples/superstore-360/tableau/README.md).

Local development:

```bash
npm run dev:tableau
```

The extension SPA is `packages/tableau`; the SPCS backend is `packages/tableau-server`;
the Cloudflare Worker / Node edge is `packages/tableau-edge`. Generate a Desktop
`.trex` with:

```bash
node packages/tableau/scripts/generate-trex.mjs http://localhost:5174
```

## Scripts (`apps/tableau/scripts/`)

All read only `apps/tableau/.env` (copy `.env.example`; its commented sections at
the end cover local dev and the self-hosted Node edge).

- `validate-env.sh [--live]` read-only check; run before deploying.
- `deploy-spcs.sh` build, push, roll the service, read the spec back, smoke test.
- `set-edge-secrets.sh` / `deploy-edge.sh` Worker secrets and deploy (honors `NETWORK_MODE`).
- `fill-dev-secrets.sh`, `rotate-secret.sh --shared`, `set-svc-network-policy.sh`.
- `smoke-test.sh` read-only post-deploy check (Worker `/healthz`, 401s, CORS).
- `tests/dry-run.sh` offline check with stubbed `snow`/`curl`/`wrangler`.

Auth modes: `snowflake-oauth`, `external-oauth` (Entra), `keypair-service`, `local-pat`/`pat`.

`snowflake-oauth` requests `session:role-any` (the user's default role) unless `OAUTH_ROLE` is set,
which requests `session:role:<ROLE>` instead. A default role in the integration's
`BLOCKED_ROLES_LIST` (e.g. ACCOUNTADMIN) fails sign-in with "role ... explicitly blocked"; set
`OAUTH_ROLE` to a role the user holds. Build the SPA with `VITE_TABLEAU_AUTH_MODE=snowflake-oauth`.
See `docs/tableau/tableau-install.md`.

Network policies: Snowflake checks a different policy on each hop. Edge → SPCS ingress and, in
`local-pat`, container → Cortex use the PAT user's policy (`set-svc-network-policy.sh`).
`snowflake-oauth` token requests and the Cortex calls made with the user token use the
**security integration's** policy, never the user's, so set `NETWORK_POLICY` on the integration
to allow `SYSTEM$GET_SNOWFLAKE_EGRESS_IP_RANGES()`. Without it, sign-in fails with
`502 Token exchange failed` (`invalid_client` in the container log). See
[Network policies](../../docs/tableau/tableau-install.md#network-policies).

`external-oauth` (Entra) additionally needs: Access-token optional claim `upn` and an
`aud` that matches `EXTERNAL_OAUTH_AUDIENCE` (`requestedAccessTokenVersion` 1 → `api://…`;
version 2 → resource app GUID); EAI rule `ENTRA_EGRESS` (`login.microsoftonline.com:443`
and related hosts); and `NETWORK_POLICY` on the **External OAuth** integration (same
ingress policy as snowflake-oauth). Without the integration policy, Entra sign-in
succeeds then Cortex returns 390422 against the account policy. Identity:
`TableauServerUsername` = Entra `upn` = Snowflake `LOGIN_NAME`. Details in
[docs/tableau/tableau-install.md](../../docs/tableau/tableau-install.md) (`external-oauth` and T10).
