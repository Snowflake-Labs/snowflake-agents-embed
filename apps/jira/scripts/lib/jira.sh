#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Jira script helpers: .env writes, Atlassian site hosts, credentialed curl and the Node version check.
# Source this file after scripts/lib/log.sh and env.sh; it sets no shell options. Bash 3.2 safe.

# env_set FILE KEY — sets KEY to $ENV_SET_VAL (read from the environment, so the value never reaches argv).
# Writes a 0600 temp file next to FILE, then moves it over FILE.
env_set() {
  local file="$1" key="$2" tmp
  tmp="$(mktemp "${file}.XXXXXX")"
  chmod 600 "$tmp"
  ENV_SET_KEY="$key" awk '
    BEGIN { k = ENVIRON["ENV_SET_KEY"]; v = ENVIRON["ENV_SET_VAL"]; done = 0 }
    {
      line = $0
      sub(/^[ \t]+/, "", line)
      if (!done && index(line, k) == 1 && substr(line, length(k) + 1) ~ /^[ \t]*=/) { print k "=" v; done = 1; next }
      print
    }
    END { if (!done) print k "=" v }
  ' "$file" > "$tmp" || { rm -f "$tmp"; return 1; }
  mv "$tmp" "$file"
  chmod 600 "$file"
}

# site_host VALUE — prints the lower-case host of an Atlassian site URL or bare host; empty unless it is
# <name>.atlassian.net (or jira-dev.com for Atlassian's own staging sites).
site_host() {
  local h="${1#https://}"
  h="${h#http://}"; h="${h%%/*}"
  h="$(printf '%s' "$h" | tr '[:upper:]' '[:lower:]')"
  [[ "$h" =~ ^[a-z0-9][a-z0-9-]*\.(atlassian\.net|jira-dev\.com)$ ]] && printf '%s' "$h"
  return 0
}

# in_csv VALUE CSV — true when VALUE (case-insensitive) is one of the comma-separated entries.
in_csv() {
  local want e
  want="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  IFS=',' read -ra _entries <<<"$2"
  for e in ${_entries[@]+"${_entries[@]}"}; do
    e="$(printf '%s' "${e// /}" | tr '[:upper:]' '[:lower:]')"
    [[ -n "$e" && "$e" == "$want" ]] && return 0
  done
  return 1
}

# curl_cfg_safe VALUE — true when VALUE can sit inside a quoted curl config string without escaping.
curl_cfg_safe() {
  [[ -n "$1" && "$1" != *'"'* && "$1" != *'\'* && "$1" != *$'\n'* ]]
}

# atl_curl ARGS... — curl with the credential in $ATL_CURL_CONFIG (a curl config line such as
# `user = "email:token"` or `header = "Authorization: Bearer ..."`), fed on stdin so it never reaches argv.
atl_curl() {
  printf '%s\n' "$ATL_CURL_CONFIG" | curl -K - "$@"
}

# public_pem KEY — prints the public key PEM of the private key stored in .env under KEY (one line, literal \n).
# The private key goes to openssl on stdin only. Prints nothing when KEY is empty or not a key.
public_pem() {
  local pem
  pem="$(envval "$1")"
  [[ -n "$pem" ]] || return 0
  printf '%s\n' "$pem" | awk '{ gsub(/\\n/, "\n"); print }' | openssl pkey -pubout 2>/dev/null || true
}

# public_key_body KEY — the base64 body of public_pem KEY, as EXTERNAL_OAUTH_RSA_PUBLIC_KEY wants it.
public_key_body() {
  public_pem "$1" | grep -v -- '-----' | tr -d '\n'
}

# oauth_issuer / oauth_audience / oauth_role — the edge's External OAuth settings, with their defaults:
# the issuer is the edge origin, the audience the hyphenated account URL, the role AGENTS_JIRA_USER.
oauth_issuer() {
  local v; v="$(envval JIRA_OAUTH_ISSUER)"; [[ -n "$v" ]] || v="$(envval JIRA_EDGE_URL)"
  printf '%s' "${v%/}"
}
oauth_audience() {
  local v; v="$(envval JIRA_OAUTH_AUDIENCE)"
  if [[ -z "$v" ]]; then
    v="$(envval SNOWFLAKE_ACCOUNT | tr '[:upper:]_' '[:lower:]-')"
    [[ -z "$v" ]] || v="https://${v}.snowflakecomputing.com"
  fi
  printf '%s' "${v%/}"
}
oauth_role() {
  local v; v="$(envval JIRA_OAUTH_ROLE)"; printf '%s' "${v:-AGENTS_JIRA_USER}"
}

# node_at_least MIN — true when `node --version` is MIN or newer (dotted numeric compare).
node_at_least() {
  local have
  have="$(node --version 2>/dev/null | sed 's/^v//')"
  [[ -n "$have" ]] || return 1
  python3 - "$have" "$1" <<'PY'
import sys
v = lambda s: tuple(int(p) for p in s.split('-')[0].split('.'))
sys.exit(0 if v(sys.argv[1]) >= v(sys.argv[2]) else 1)
PY
}
