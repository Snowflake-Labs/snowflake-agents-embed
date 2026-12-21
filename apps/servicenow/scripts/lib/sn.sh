#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# ServiceNow REST helpers for apps/servicenow/scripts. Source after scripts/lib/{env,log}.sh with ENV_FILE set;
# sets no shell options. Call sn_init first and add sn_cleanup to the caller's EXIT trap.
#
# Auth: an OAuth client_credentials token (SERVICENOW_OAUTH_CLIENT_ID/SECRET) by default. New PDIs block basic
# auth on the REST API, and the token endpoint needs glide.oauth.inbound.client.credential.grant_type.enabled=true.
# Basic auth (SERVICENOW_USERNAME/PASSWORD) is used only when no OAuth client is set. Secrets and tokens are
# written to a 0600 curl config in a private temp dir, never to argv or stdout.

SN_BASE=""; SN_TMP=""; SN_AUTH=""

sn_cleanup() { [[ -z "$SN_TMP" ]] || rm -rf "$SN_TMP"; }

# sn_init — validates the instance URL and picks the auth method.
sn_init() {
  SN_BASE="$(envval SERVICENOW_INSTANCE_URL)"; SN_BASE="${SN_BASE%/}"
  [[ "$SN_BASE" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || die "SERVICENOW_INSTANCE_URL must be a bare https origin (e.g. https://dev12345.service-now.com) in $ENV_FILE"
  SN_TMP="$(mktemp -d)"; chmod 700 "$SN_TMP"
  if [[ -n "$(envval SERVICENOW_OAUTH_CLIENT_ID)" ]]; then
    [[ -n "$(envval SERVICENOW_OAUTH_CLIENT_SECRET)" ]] || die "SERVICENOW_OAUTH_CLIENT_SECRET is empty in $ENV_FILE"
    SN_AUTH=oauth
  elif [[ -n "$(envval SERVICENOW_USERNAME)" && -n "$(envval SERVICENOW_PASSWORD)" ]]; then
    SN_AUTH=basic
    warn "no SERVICENOW_OAUTH_CLIENT_ID: falling back to basic auth (new instances block it; see the install guide)"
  else
    die "set SERVICENOW_OAUTH_CLIENT_ID/SERVICENOW_OAUTH_CLIENT_SECRET (or SERVICENOW_USERNAME/SERVICENOW_PASSWORD) in $ENV_FILE"
  fi
}

# curl config quoting: backslash and double quote escaped.
_sn_q() { local v="${1//\\/\\\\}"; printf '"%s"' "${v//\"/\\\"}"; }

# sn_token — fetches (once per run) an OAuth access token into the private curl config. Never prints it.
sn_token() {
  [[ "$SN_AUTH" == oauth ]] || return 0
  [[ ! -s "$SN_TMP/auth.cfg" ]] || return 0
  local req="$SN_TMP/token.cfg" out="$SN_TMP/token.json" code
  ( umask 077
    { printf 'url = %s\n' "$(_sn_q "$SN_BASE/oauth_token.do")"
      printf 'data-urlencode = "grant_type=client_credentials"\n'
      printf 'data-urlencode = %s\n' "$(_sn_q "client_id=$(envval SERVICENOW_OAUTH_CLIENT_ID)")"
      printf 'data-urlencode = %s\n' "$(_sn_q "client_secret=$(envval SERVICENOW_OAUTH_CLIENT_SECRET)")"
    } > "$req" )
  code="$(curl -sS -m 30 -K "$req" -H 'Accept: application/json' -o "$out" -w '%{http_code}' 2>/dev/null || echo 000)"
  rm -f "$req"
  if [[ "$code" != 200 ]]; then
    rm -f "$out"
    die "OAuth token request to $SN_BASE failed (HTTP $code). Check the OAuth client and that
   glide.oauth.inbound.client.credential.grant_type.enabled=true on the instance."
  fi
  ( umask 077
    python3 -I - "$out" > "$SN_TMP/auth.cfg" <<'PY' ) || die "token response had no access_token"
import json, sys
tok = json.load(open(sys.argv[1])).get("access_token", "")
if not tok:
    sys.exit(1)
print('header = "Authorization: Bearer %s"' % tok.replace('"', ''))
PY
  rm -f "$out"
}

_sn_auth_cfg() {
  if [[ "$SN_AUTH" == oauth ]]; then sn_token; return 0; fi
  [[ -s "$SN_TMP/auth.cfg" ]] && return 0
  ( umask 077; printf 'user = %s\n' "$(_sn_q "$(envval SERVICENOW_USERNAME):$(envval SERVICENOW_PASSWORD)")" > "$SN_TMP/auth.cfg" )
}

# sn_request METHOD PATH [JSON_BODY] — prints the response body; the status is in $SN_TMP/status (sn_status).
# Dies on HTTP >= 400 unless SN_ALLOW_FAIL=1.
sn_request() {
  local method="$1" path="$2" body="${3:-}" code
  _sn_auth_cfg
  local -a args=(-sS -m 60 -K "$SN_TMP/auth.cfg" -X "$method" -H 'Accept: application/json' -o "$SN_TMP/body" -w '%{http_code}')
  if [[ -n "$body" ]]; then
    printf '%s' "$body" > "$SN_TMP/req.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$SN_TMP/req.json")
  fi
  code="$(curl "${args[@]}" "$SN_BASE$path" 2>/dev/null || echo 000)"
  rm -f "$SN_TMP/req.json"
  printf '%s' "$code" > "$SN_TMP/status"
  cat "$SN_TMP/body" 2>/dev/null || true
  if [[ "${SN_ALLOW_FAIL:-0}" != 1 && ( "$code" == 000 || "$code" -ge 400 ) ]]; then
    die "$method ${path%%\?*} answered HTTP $code"
  fi
  return 0
}

sn_status() { cat "$SN_TMP/status" 2>/dev/null || echo 000; }
sn_get()    { sn_request GET "$1"; }
sn_post()   { sn_request POST "$1" "$2"; }
sn_patch()  { sn_request PATCH "$1" "$2"; }
sn_delete() { sn_request DELETE "$1"; }

# sn_field FIELD — reads .result[0].FIELD (or .result.FIELD) from a Table API response on stdin.
sn_field() {
  python3 -I -c '
import json, sys
try:
    r = json.load(sys.stdin).get("result")
except Exception:
    sys.exit(0)
if isinstance(r, list):
    r = r[0] if r else {}
v = (r or {}).get(sys.argv[1], "")
print(v.get("value", "") if isinstance(v, dict) else v)' "$1"
}

# sn_json K1 V1 K2 V2 ... — prints a JSON object of string values (safe for any characters).
sn_json() { python3 -I -c 'import json,sys; a=sys.argv[1:]; print(json.dumps(dict(zip(a[::2], a[1::2]))))' "$@"; }

# sn_q VALUE — URL-encodes one query value.
sn_q() { python3 -I -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }

# sn_find TABLE ENCODED_QUERY [FIELD] — prints FIELD (default sys_id) of the first match, empty if none.
sn_find() {
  sn_get "/api/now/table/$1?sysparm_limit=1&sysparm_fields=${3:-sys_id}&sysparm_query=$(sn_q "$2")" | sn_field "${3:-sys_id}"
}

# sn_set_property NAME VALUE — PATCH the sys_properties row with this name, or POST it if absent.
sn_set_property() {
  local name="$1" value="$2" id
  id="$(sn_find sys_properties "name=$name")"
  if [[ -n "$id" ]]; then
    sn_patch "/api/now/table/sys_properties/$id" "$(sn_json value "$value")" >/dev/null
  else
    sn_post /api/now/table/sys_properties "$(sn_json name "$name" value "$value" type string)" >/dev/null
  fi
}

# sn_scope_id SCOPE — sys_id of the installed app, empty when it is not installed. Reads sys_scope (sys_store_app reads
# 403 over the API on PDIs), then sys_app (a custom app's record shares the sys_id) when sys_scope is refused or finds
# nothing. Dies, naming the scope and the access needed, when neither table can be read.
sn_scope_id() {
  local id st1 st2
  id="$(SN_ALLOW_FAIL=1 sn_find sys_scope "scope=$1")"; st1="$(sn_status)"
  [[ "$st1" == 200 && -n "$id" ]] && { printf '%s' "$id"; return 0; }
  id="$(SN_ALLOW_FAIL=1 sn_find sys_app "scope=$1")"; st2="$(sn_status)"
  [[ "$st2" == 200 ]] && { printf '%s' "$id"; return 0; }
  [[ "$st1" == 200 ]] && return 0
  die "cannot tell whether $1 is installed on $SN_BASE: sys_scope answered HTTP $st1 and sys_app HTTP $st2.
   The OAuth client's user (SERVICENOW_OAUTH_CLIENT_ID, or SERVICENOW_USERNAME) needs read access to sys_scope or
   sys_app: the admin role, or a table read ACL on sys_scope or sys_app for one of its roles."
}

# sn_jwt_provider_name SCOPE — the name setup-cert.sh gives the certificate, the JWT Keys and the JWT Provider.
sn_jwt_provider_name() { printf 'Snowflake Agents (%s)' "$1"; }

# sn_link_jwt_provider SCOPE — point SCOPE.jwt_provider at the existing JWT Provider "Snowflake Agents (SCOPE)"; no key
# is made. Sets SN_JWT_PROVIDER to its sys_id. Returns 1, changing nothing, when there is no such provider.
sn_link_jwt_provider() {
  SN_JWT_PROVIDER="$(sn_find jwt_provider "name=$(sn_jwt_provider_name "$1")")"
  [[ -n "$SN_JWT_PROVIDER" ]] || return 1
  sn_set_property "$1.jwt_provider" "$SN_JWT_PROVIDER"
}
