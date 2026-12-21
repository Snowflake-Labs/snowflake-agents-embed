---
name: slack-teardown
version: "1.0"
description: >
  Tears down Snowflake Agents for Slack (Unofficial). Wraps apps/slack/scripts/teardown.sh
  (plan, confirm, down --yes, verify) for the Path A install, including the ingress network
  policy (--drop-ingress-policy) and the role-grant backup, then covers what the script leaves:
  the Slack app and a self-hosted Node edge. Use when
  the user asks to tear down, wipe, uninstall or greenfield the Slack host.
user-invocable: true
allowed-tools:
  - read
  - bash
---

## What it does

Removes the Slack host's Snowflake objects, the Cloudflare Worker and its KV namespace with `teardown.sh`, then walks the
user through the parts the script leaves in place. Canonical steps:
[slack-install.md § 10](../../docs/slack/slack-install.md#10-tear-down).

Ask the user which scope they want before step 0:

- **Partial**: keep the edge with `--keep-worker` (the Worker, its KV namespace and every account link in it), or drop only
  the objects they name by hand (for example `ALTER SERVICE … SUSPEND`).
- **Full wipe**: the script without `--keep-worker` and with `--drop-ingress-policy`, then every step in "After the script".

## Hard rules

- **Teardown touches shared Snowflake, Cloudflare and the Slack workspace and cannot be undone.** Ask before anything that
  changes state, show the `plan` output first, and run `down` only with `--yes` after the user confirms. Do **not** run this
  skill while only authoring or reviewing it.
- The script reads only `apps/slack/.env` (`SNOWFLAKE_ACCOUNT`, `EDGE_WORKER_NAME`, `SLACK_KV_NAMESPACE_ID`). Do not rewrite it.
- Never print a secret, PAT or bot token. `SHOW USER PROGRAMMATIC ACCESS TOKENS` lists names only; keep it that way.
- Never commit rendered values or secrets.
- Never edit the account network policy or a person's policy, and never unset a policy by hand. With
  `--drop-ingress-policy` the script unsets `AGENTS_SLACK_INGRESS_POLICY` only from `AGENTS_SLACK_*` users whose own policy it
  is; an e2e user with its own policy, or any other user, is reported and left.
- The script saves `AGENTS_SLACK_USER`'s grants to `apps/slack/.teardown/AGENTS_SLACK_USER.sql` before it drops the role, and
  does not drop the role if that fails. Never delete the file before the replay.

## Keep

- The Slack app (see "After the script"), and `AGENTS_SLACK_INGRESS_POLICY` unless `--drop-ingress-policy`.
- Teams, Tableau, Power BI and Salesforce objects (`AGENTS_TEAMS_*`, `AGENTS_TABLEAU_*`, `AGENTS_POWERBI_*`,
  `AGENTS_SALESFORCE_*`), their Workers and apps.
- Cortex agents (`DEFAULT_AGENT_FQN`) and their data.
- `apps/slack/.env` and `apps/slack/e2e/.auth/`.

## Prerequisites

- `snow` connection able to run `SYSADMIN` and `ACCOUNTADMIN` SQL. `snow -c <conn>` goes after the subcommand.
- Wrangler logged in (the script runs it from `packages/slack-edge`).
- `SNOWFLAKE_ACCOUNT` set in `apps/slack/.env`; without it the account check is skipped with a warning.

## Manual runbook

### 0. Preflight (read-only)

```bash
snow sql -c <conn> -q "SELECT CURRENT_ACCOUNT_NAME(), CURRENT_ROLE()"     # must be SNOWFLAKE_ACCOUNT
bash apps/slack/scripts/teardown.sh plan -c <conn> [--drop-ingress-policy]  # every object as exists, missing or kept
bash scripts/role-grants.sh save --host slack --exclude-db AGENTS_SLACK_APP_DB -c <conn>   # optional; down saves the same file
```

Show the user the plan and get confirmation for the scope.

### 1. Script

```bash
bash apps/slack/scripts/teardown.sh down --yes -c <conn> --drop-ingress-policy   # Full wipe
bash apps/slack/scripts/teardown.sh down --yes -c <conn> --keep-worker            # Partial: keep the edge and the policy
```

Drop order: Worker `agents-embed-slack` (or `EDGE_WORKER_NAME`), KV namespace `SLACK_KV_NAMESPACE_ID` (by id, whatever its
title: `SLACK_BOT_LINKS` or an older one), service `AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK`, compute pool
`AGENTS_SLACK_APP_POOL` (stopped first), EAI `AGENTS_SLACK_EAI`, network rules `SF_EGRESS`/`SLACK_EGRESS`, integration
`AGENTS_SLACK_OAUTH`, database `AGENTS_SLACK_APP_DB` (image repo, secrets and `STATE.SLACK_STATE` with it), user
`AGENTS_SLACK_SVC` (its PATs and its policy attachment with it), network policy `AGENTS_SLACK_INGRESS_POLICY` (only with
`--drop-ingress-policy`; detached first from `AGENTS_SLACK_*` users that carry it as their own), role `AGENTS_SLACK_USER`
(after its grants are saved to `apps/slack/.teardown/`).

Every step is idempotent. A failed step is reported (`failed: <action>`), the rest still run, and the script exits non-zero.

### 2. After the script (ask first)

1. **Slack app:** the user deletes it at <https://api.slack.com/apps> (Basic Information, Delete App), or uninstalls it from
   the workspace. Either revokes the bot token.
2. **Ingress policy (if kept):** re-run `down --yes --drop-ingress-policy`. If it fails because a person or another host's
   user still carries the policy, report the user named in the warning; do not unset it.
3. **Re-install:** after bootstrap, `bash scripts/role-grants.sh replay --host slack -c <conn>` restores the saved grants; report
   any grant that names a missing object. `mint-svc-pat.sh --apply --replace` then mints a new `SPCS_PAT`.
4. **Node edge (self-hosted):** `docker stop slack-edge`, `docker rm slack-edge`, and remove the `slack-edge-data` volume
   (it holds the account links). Mention the host it ran on.

### 3. Verify

- `bash apps/slack/scripts/teardown.sh plan -c <conn> --drop-ingress-policy` ends `0 object(s) exist` (with `--keep-worker`, only
  the Worker and KV namespace remain; without the flag the policy shows as `kept`).
- `SHOW SERVICES LIKE 'AGENTS_SLACK%'` and `SHOW NETWORK POLICIES LIKE 'AGENTS_SLACK%'` are empty (full wipe).

## Known failure modes

| Message | Next |
|---|---|
| `down removes live resources; review plan, then re-run with --yes` | Show the plan, confirm, add `--yes` |
| `connected to account <X>, but the env targets <Y>; refusing to change anything` | Wrong `snow` connection; switch `-c` |
| `could not read CURRENT_ACCOUNT_NAME(); is the snow connection working?` | Fix the connection or login |
| `<N> teardown step(s) failed; fix and re-run (steps are idempotent)` | Read the `failed: …` lines, fix (role, grant, lock), re-run `down --yes` |
| `SLACK_KV_NAMESPACE_ID is not a 32-hex namespace id` | Fix or clear the value in `.env`; a `REPLACE_*` placeholder is skipped |
| `EDGE_WORKER_NAME "<name>" is not a valid Worker name` | Fix the value in `.env` |
| Worker shows `missing` but still serves | Wrangler is logged in to another Cloudflare account, or `EDGE_WORKER_NAME` differs |
| `network policy AGENTS_SLACK_INGRESS_POLICY is attached to user <U>, which is not one of ours` | A person or another host uses it; report it and leave it (never the account policy) |
| `Snowflake says <U> carries AGENTS_SLACK_INGRESS_POLICY, but its user-level policy reads "<P>"; not unsetting` | Expected for an e2e user with its own policy; leave it |
| `could not back up the grants of AGENTS_SLACK_USER; not dropping it` | Fix the connection or role (`SHOW GRANTS TO ROLE AGENTS_SLACK_USER`), re-run `down --yes` |
| Compute pool drop fails | A service from another host still runs on it; stop only with the user's approval |
