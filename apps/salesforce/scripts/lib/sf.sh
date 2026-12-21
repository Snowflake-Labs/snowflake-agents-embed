#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Salesforce CLI preflight for apps/salesforce/scripts. Source after scripts/lib/{env,log}.sh.
# Sets SF_ORG_ALIAS and SF_LOGIN_URL from $ENV_FILE; sets no shell options.

# Die unless SF_ORG_ALIAS is set in .env. There is no default: a wrong org is worse than none.
require_sf_alias() {
  SF_ORG_ALIAS="$(envval SF_ORG_ALIAS)"
  SF_LOGIN_URL="$(envval SF_LOGIN_URL)"; SF_LOGIN_URL="${SF_LOGIN_URL:-https://login.salesforce.com}"
  [[ -n "$SF_ORG_ALIAS" ]] || die "set SF_ORG_ALIAS in apps/salesforce/.env (the alias you log in with: sf org login web -a <alias>)"
}

# Die unless `sf` is the Salesforce CLI. Another `sf` (e.g. a Symfony or SFTP tool) can shadow it on PATH.
require_sf_binary() {
  local v
  command -v sf >/dev/null 2>&1 || die "Salesforce CLI not found. Install it: npm install -g @salesforce/cli"
  v="$(sf --version 2>/dev/null || true)"
  if [[ "$v" != *@salesforce/cli* ]]; then
    die "'sf' on PATH is not the Salesforce CLI (sf --version: ${v:-no output}).
   Check with: which -a sf
   Fix for this shell: export PATH=\"\$(npm prefix -g)/bin:\$PATH\""
  fi
}

# Die unless the org alias is authenticated. The login is interactive, so the user runs it.
require_sf_org() {
  local out
  out="$(sf org display -o "$SF_ORG_ALIAS" --json 2>/dev/null)" \
    || die "org '$SF_ORG_ALIAS' is not logged in. Run it yourself (it opens a browser):
   sf org login web --instance-url $SF_LOGIN_URL -a $SF_ORG_ALIAS"
  if [[ "$out" == *'"connectedStatus"'* && "$out" != *'"connectedStatus": "Connected"'* ]]; then
    die "org '$SF_ORG_ALIAS' is not connected (expired or revoked session). Log in again:
   sf org login web --instance-url $SF_LOGIN_URL -a $SF_ORG_ALIAS"
  fi
}

# Alias + binary + login, in that order.
require_sf_cli() {
  require_sf_alias
  require_sf_binary
  require_sf_org
}
