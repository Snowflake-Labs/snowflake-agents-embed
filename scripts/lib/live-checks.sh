#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Read-only Snowflake checks for validate-env.sh --live. Source after env.sh and snow.sh; uses the caller's ok/warn/fail
# (defined here if the caller has none). Sets no shell options.
declare -F ok >/dev/null   || ok()   { echo "  ok    $*"; }
declare -F warn >/dev/null || warn() { echo "  warn  $*"; }
declare -F fail >/dev/null || fail() { echo "  FAIL  $*"; }

_lc_json() { snow_sql --format json -q "$1" 2>/dev/null; }

# live_snowflake_checks ROLE [AGENT_FQN] [PAT_USER] [SERVICE_FQN]
#   account      CURRENT_ACCOUNT_NAME() matches SNOWFLAKE_ACCOUNT in the .env
#   agent        ROLE has USAGE on AGENT_FQN
#   endpoint     ROLE holds a SERVICE_FQN service role (…!ALL_ENDPOINTS_USAGE or similar)
#   secrets      ROLE holds no READ or USAGE on any secret (end-user roles never read secrets)
#   policy       PAT_USER has a user-level network policy with a non-empty ALLOWED_IP_LIST or ALLOWED_NETWORK_RULE_LIST
live_snowflake_checks() {
  local role="$1" agent="${2:-}" pat_user="${3:-}" service="${4:-}" want got grants

  want="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"; want="${want##*-}"
  got="$(_lc_json "SELECT CURRENT_ACCOUNT_NAME() AS A" | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["A"])' 2>/dev/null || true)"
  if [[ -z "$got" ]]; then fail "could not query Snowflake (snow connection${CONN:+ $CONN})"; return 0; fi
  if [[ -z "$want" ]]; then warn "SNOWFLAKE_ACCOUNT unset; connected to ${got}"
  elif [[ "$(printf '%s' "$got" | tr '[:lower:]' '[:upper:]')" == "$(printf '%s' "$want" | tr '[:lower:]' '[:upper:]')" ]]; then ok "snow connection is account ${got}"
  else fail "snow connection is account ${got}, .env says ${want} (set SNOWFLAKE_CONNECTION or pass -c)"; fi

  grants="$(_lc_json "SHOW GRANTS TO ROLE ${role}")" || { fail "role ${role} not found or not visible"; return 0; }
  # Process substitution, not a pipe: ok/fail must run in this shell so the caller's counters move.
  local level msg
  while IFS='|' read -r level msg; do
    case "$level" in ok|warn|fail) "$level" "$msg" ;; esac
  done < <(LC_GRANTS="$grants" LC_AGENT="$agent" LC_SERVICE="$service" LC_ROLE="$role" python3 -c '
import json, os
rows = json.loads(os.environ["LC_GRANTS"] or "[]")
role, agent, service = os.environ["LC_ROLE"], os.environ["LC_AGENT"].upper(), os.environ["LC_SERVICE"].upper()
norm = lambda s: s.replace(chr(34), "").upper()
secrets = [r["name"] for r in rows if str(r.get("granted_on", "")).upper() == "SECRET"]
if secrets:
    print(f"fail|{role} holds grants on secret(s) {chr(44).join(secrets)}; end-user roles must not read secrets")
else:
    print(f"ok|{role} holds no secret grants")
if agent:
    hit = any(norm(r.get("name", "")) == norm(agent) and str(r.get("privilege", "")).upper() in ("USAGE", "OWNERSHIP")
              and str(r.get("granted_on", "")).upper() in ("AGENT", "CORTEX_AGENT") for r in rows)
    print(f"ok|{role} has USAGE on agent {agent}" if hit else f"fail|{role} has no USAGE on agent {agent}")
if service:
    # Listed as granted_on "SERVICE ROLE", name DB.SCHEMA.SERVICE.ROLE_NAME (older output used "!").
    hit = any(str(r.get("granted_on", "")).upper().replace(" ", "_") == "SERVICE_ROLE"
              and norm(r.get("name", "")).replace("!", ".").startswith(norm(service) + ".") for r in rows)
    print(f"ok|{role} holds a service role on {service}" if hit else
          f"fail|{role} holds no service role on {service} (GRANT SERVICE ROLE {service}!ALL_ENDPOINTS_USAGE TO ROLE {role})")
')

  if [[ -n "$pat_user" ]]; then
    local np ips
    np="$(_lc_json "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${pat_user}" \
      | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d[0]["value"] if d and d[0].get("level")=="USER" else "")' 2>/dev/null || true)"
    if [[ -z "$np" ]]; then fail "${pat_user} has no user-level network policy (PATs need one; run set-svc-network-policy.sh --apply)"
    else
      ips="$(_lc_json "DESCRIBE NETWORK POLICY ${np}" \
        | python3 -c 'import json,sys; print(next((r.get("value") or "" for r in json.load(sys.stdin) if str(r.get("name","")).upper() in ("ALLOWED_IP_LIST","ALLOWED_NETWORK_RULE_LIST") and str(r.get("value") or "").strip() not in ("","[]")), ""))' 2>/dev/null || true)"
      if [[ -n "$ips" ]]; then ok "${pat_user} uses network policy ${np}"
      else fail "${pat_user}'s network policy ${np} allows nothing (empty ALLOWED_IP_LIST and ALLOWED_NETWORK_RULE_LIST) or is unreadable"; fi
    fi
  fi
}
