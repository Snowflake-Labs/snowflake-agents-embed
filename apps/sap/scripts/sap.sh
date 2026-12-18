#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# SAP script helpers: .env writes, the edge's External OAuth settings and key export. Source this file after
# scripts/lib/log.sh and env.sh; it sets no shell options. Bash 3.2 safe.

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
# the issuer is the edge origin, the audience the hyphenated account URL, the role AGENTS_SAP_USER.
oauth_issuer() {
  local v; v="$(envval SAP_OAUTH_ISSUER)"; [[ -n "$v" ]] || v="$(envval SAP_EDGE_URL)"
  printf '%s' "${v%/}"
}
oauth_audience() {
  local v; v="$(envval SAP_OAUTH_AUDIENCE)"
  if [[ -z "$v" ]]; then
    v="$(envval SNOWFLAKE_ACCOUNT | tr '[:upper:]_' '[:lower:]-')"
    [[ -z "$v" ]] || v="https://${v}.snowflakecomputing.com"
  fi
  printf '%s' "${v%/}"
}
oauth_role() {
  local v; v="$(envval SAP_OAUTH_ROLE)"; printf '%s' "${v:-AGENTS_SAP_USER}"
}
