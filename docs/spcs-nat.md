# The SPCS egress NAT and the service user's network policy

Every host's edge calls the SPCS ingress with a service PAT (`SPCS_PAT`, minted by `mint-svc-pat.sh` for `AGENTS_<HOST>_SVC`).
Snowflake only accepts a PAT from a user that has a network policy, so `set-svc-network-policy.sh` gives the service user one.
That policy has to allow two sources:

| Hop | Source IP | In the policy as |
|---|---|---|
| Edge to SPCS ingress | Cloudflare (or your Node edge's egress) | `https://www.cloudflare.com/ips-v4`, fetched by the script |
| Container to Snowflake (Cortex, SQL) as the service user | the compute pool's public NAT | the CIDR you pass with `--nat-cidr` |

A policy with only the Cloudflare ranges lets ingress through and then fails the container's own calls with **390422**
("Incoming request with IP/Token X is not allowed to access Snowflake"). The chat shows an agent error, not a sign-in error.
Self-hosted Node edges and privatelink installs add their own egress range with `--nat-cidr` as well.

## Find the NAT range

1. Send one chat message through the edge so the container makes a call, then run the host's policy script without `--apply`:

   ```bash
   bash apps/<host>/scripts/set-svc-network-policy.sh
   ```

   It prints candidates from two places and adds neither:
   - `blocked login (390422) from <ip>`: rows in `LOGIN_HISTORY` for the service user;
   - `service log refusal from <ip>`: the line `Incoming request with IP/Token <ip> is not allowed` in the
     service's container log (`SYSTEM$GET_SERVICE_LOGS`). Some hosts only show the block here.

   By hand: `SELECT client_ip FROM TABLE(INFORMATION_SCHEMA.LOGIN_HISTORY()) WHERE user_name = 'AGENTS_<HOST>_SVC' AND error_code = 390422;`
   and `SELECT SYSTEM$GET_SERVICE_LOGS('<db>.PUBLIC.<service>', '0', '<container>', 500);`.
2. **Check the candidate before you allow it.** Anyone who tries the service user's name from anywhere creates a 390422 row.
   The pool NAT shows up in the service log, appears for every service on the same pools in the account, and stays the same across
   restarts. An address you cannot tie to the service is not the NAT.
3. Allow the /24 and re-run the message:

   ```bash
   bash apps/<host>/scripts/set-svc-network-policy.sh --nat-cidr 198.51.100.0/24 --apply
   ```

   Re-runs keep the ranges already on the policy, so you pass `--nat-cidr` once. `--allow-observed` adds every printed candidate.
   Use it only when you have checked each one.

Check the range again after you re-create the compute pool, move region, or change `NETWORK_MODE`.

## Related flags

- `--nat-only --policy <name> --user <user>`: a policy with only the NAT, for users the edge never calls directly (for example
  Jira's portal service user).
- `--replace`: take over a user that already has a different user-level policy. Without it the script leaves that policy alone.
- `--user` must be one of the host's own `AGENTS_<HOST>_*` users. `--any-user` overrides this, but never put a person's
  user on these policies.
- Account-level network policies are never touched.

## Tear down

A network policy cannot be dropped while a user carries it (error 001492). The teardowns use `detach_and_drop_policy`
(`scripts/lib/policy-detach.sh`): it unsets the policy only from the host's own users, and only where it is that user's
current policy. Any other user is reported and left alone, and the drop stops there. The ingress policy is dropped only with
`--drop-ingress-policy`.
