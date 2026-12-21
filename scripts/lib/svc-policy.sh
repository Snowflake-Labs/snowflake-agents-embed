#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# The service user's network policy (shared by every host's set-svc-network-policy.sh). In the wrapper set:
#   ENV_FILE         apps/<host>/.env
#   HOST_PREFIX      e.g. AGENTS_JIRA: --user must start with it (unless --any-user)
#   POLICY           e.g. AGENTS_JIRA_INGRESS_POLICY (--policy overrides)
#   DEFAULT_USER     e.g. AGENTS_JIRA_SVC
#   POLICY_COMMENT   e.g. 'Cloudflare + SPCS NAT egress for the Agents Jira edge'
#   DEFAULT_SERVICE  optional, e.g. AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA: its log is searched for blocked NAT IPs
# then call svc_policy_main "$@". It sets no shell options; the wrapper runs under set -euo pipefail.
#
# The edge calls SPCS ingress from Cloudflare IPs; the container then calls Snowflake/Cortex from the compute pool's
# public NAT. A policy with only Cloudflare ranges lets ingress through and then 390422s the Cortex hop, so the list is:
#   - https://www.cloudflare.com/ips-v4 (with --nat-only, only to strip them from the existing list)
#   - the SPCS NAT CIDRs you pass with --nat-cidr
#   - extra CIDRs already on the policy, so a re-run does not drop the NAT range
# Blocked IPs (390422 in LOGIN_HISTORY for the user, or "Incoming request with IP/Token ... is not allowed" in the
# service log) are printed as candidate /24s and added only with --allow-observed: anyone can cause a 390422 row,
# so check each candidate is the pool NAT first (docs/spcs-nat.md). Account-level policies are never touched.
_SVC_POLICY_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=log.sh
source "$_SVC_POLICY_LIB/log.sh"
# shellcheck source=env.sh
source "$_SVC_POLICY_LIB/env.sh"
# shellcheck source=snow.sh
source "$_SVC_POLICY_LIB/snow.sh"
# shellcheck source=guard.sh
source "$_SVC_POLICY_LIB/guard.sh"

svc_policy_usage() {
  cat <<USAGE
usage: $(basename "$0") [-c <conn>] [--user NAME] [--policy NAME] [--nat-cidr CIDR]... [--nat-only]
       [--service DB.SCHEMA.SVC] [--allow-observed] [--apply] [--replace] [--any-user]
  default user ${DEFAULT_USER}, policy ${POLICY}; dry run unless --apply
USAGE
}

_svc_sql() { snow_sql --silent "$@"; }
_svc_json_field() { python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0][sys.argv[1]] if d else '')" "$1" 2>/dev/null || true; }

# _svc_log_blocked SERVICE — prints the IPs the service log says were refused, one per line (best effort).
_svc_log_blocked() {
  local svc="$1" containers c
  containers="$(_svc_sql --format json -q "SHOW SERVICE CONTAINERS IN SERVICE ${svc}" 2>/dev/null \
    | python3 -c 'import json,sys; [print(r.get("container_name","")) for r in json.load(sys.stdin)]' 2>/dev/null || true)"
  for c in $containers; do
    [[ "$c" =~ ^[A-Za-z0-9_-]+$ ]] || continue
    _svc_sql --format json -q "SELECT SYSTEM\$GET_SERVICE_LOGS('${svc}', '0', '${c}', 1000) AS L" 2>/dev/null \
      | python3 -c '
import json, re, sys
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(0)
text = str(rows[0].get("L", "")) if rows else ""
for ip in sorted(set(re.findall(r"IP/Token (\d{1,3}(?:\.\d{1,3}){3}) is not allowed", text))):
    print(ip)' 2>/dev/null || true
  done
}

svc_policy_main() {
  : "${ENV_FILE:?}" "${HOST_PREFIX:?}" "${POLICY:?}" "${DEFAULT_USER:?}"
  local apply=0 replace=0 allow_observed=0 nat_only=0 any_user=0 service="${DEFAULT_SERVICE:-}"
  local -a nat_cidrs=()
  CONN="${CONN:-}"; USER_NAME="$DEFAULT_USER"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
      --user) USER_NAME="${2:?--user needs a value}"; shift 2 ;;
      --policy) POLICY="${2:?--policy needs a value}"; shift 2 ;;
      --nat-cidr) nat_cidrs+=("${2:?--nat-cidr needs a CIDR}"); shift 2 ;;
      --nat-only) nat_only=1; shift ;;
      --service) service="${2:?--service needs DB.SCHEMA.NAME}"; shift 2 ;;
      --allow-observed) allow_observed=1; shift ;;
      --apply) apply=1; shift ;;
      --replace) replace=1; shift ;;
      --any-user) any_user=1; shift ;;
      -h|--help) svc_policy_usage; exit 0 ;;
      *) die "unknown argument: $1" ;;
    esac
  done
  [[ -n "$CONN" || ! -f "$ENV_FILE" ]] || CONN="$(envval SNOWFLAKE_CONNECTION)"
  [[ "$USER_NAME" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "user \"${USER_NAME}\" is not a plain Snowflake identifier"
  [[ "$POLICY" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "policy \"${POLICY}\" is not a plain Snowflake identifier"
  [[ -z "$service" || "$service" =~ ^[A-Za-z0-9_]+\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$ ]] || die "--service must be DB.SCHEMA.NAME"
  if [[ "$any_user" == 0 && "$(printf '%s' "$USER_NAME" | tr '[:lower:]' '[:upper:]')" != "${HOST_PREFIX}_"* ]]; then
    die "user ${USER_NAME} is not a ${HOST_PREFIX}_* user; pass --any-user if you really mean another user's policy"
  fi
  command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"

  # Fetched with --nat-only too: there it only says which existing entries to strip.
  local ranges=""
  command -v curl >/dev/null || die "curl not found on PATH"
  ranges="$(curl -fsS -m 20 https://www.cloudflare.com/ips-v4)" || die "could not fetch https://www.cloudflare.com/ips-v4"
  ranges="$(tr -d '\r' <<<"$ranges" | sed '/^[[:space:]]*$/d')"
  [[ -n "$ranges" ]] || die "Cloudflare IP list is empty"
  local cidr
  while IFS= read -r cidr; do
    [[ "$cidr" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || die "unexpected line in the Cloudflare IP list: ${cidr}"
  done <<<"$ranges"
  local account
  account="$(_svc_sql --format json -q "SELECT CURRENT_ACCOUNT_NAME() AS A" | _svc_json_field A)"
  [[ -n "$account" ]] || die "could not query Snowflake; check the snow connection"
  [[ ! -f "$ENV_FILE" ]] || require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
  echo "Snowflake account: ${account}"
  echo "PAT user:          ${USER_NAME}"
  echo "Policy:            ${POLICY}$( (( nat_only )) && echo ' (NAT only)')"

  local existing blocked log_blocked=""
  existing="$(_svc_sql --format json -q "DESCRIBE NETWORK POLICY ${POLICY}" 2>/dev/null || echo '[]')"
  blocked="$(_svc_sql --format json -q "SELECT DISTINCT client_ip AS CLIENT_IP FROM TABLE(SNOWFLAKE.INFORMATION_SCHEMA.LOGIN_HISTORY(RESULT_LIMIT => 1000)) WHERE user_name = '${USER_NAME}' AND error_code = 390422" 2>/dev/null || echo '[]')"
  [[ -z "$service" ]] || log_blocked="$(_svc_log_blocked "$service")"

  local ip_list
  ip_list="$(
    CF_RANGES="$ranges" EXISTING_JSON="$existing" BLOCKED_JSON="$blocked" LOG_BLOCKED="$log_blocked" \
    ALLOW_OBSERVED="$allow_observed" NAT_ONLY="$nat_only" \
    NAT_CIDRS="$(printf '%s\n' "${nat_cidrs[@]+"${nat_cidrs[@]}"}")" \
    python3 - <<'PY'
import ipaddress, json, os, sys

def parse_cidrs(text):
    out = []
    for line in (text or "").replace(",", "\n").splitlines():
        line = line.strip().strip("'\"")
        if not line:
            continue
        try:
            out.append(str(ipaddress.ip_network(line, strict=False)))
        except ValueError:
            sys.exit(f"unexpected CIDR: {line}")
    return out

def public_v4(addr):
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return ip.version == 4 and not (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified
    )

cf = parse_cidrs(os.environ.get("CF_RANGES", ""))
cf_set = set(cf)
extras = parse_cidrs(os.environ.get("NAT_CIDRS", ""))
try:
    desc = json.loads(os.environ.get("EXISTING_JSON") or "[]")
except json.JSONDecodeError:
    desc = []
for row in desc:
    if str(row.get("name", "")).upper() == "ALLOWED_IP_LIST":
        extras.extend(parse_cidrs(row.get("value") or ""))
try:
    blocked = json.loads(os.environ.get("BLOCKED_JSON") or "[]")
except json.JSONDecodeError:
    blocked = []
ips = [("blocked login (390422)", str(r.get("CLIENT_IP") or r.get("client_ip") or "")) for r in blocked]
ips += [("service log refusal", ip) for ip in (os.environ.get("LOG_BLOCKED") or "").split()]
observed = []
for source, ip in ips:
    if public_v4(ip):
        net = str(ipaddress.ip_network(f"{ip}/24", strict=False))
        print(f"{source} from {ip}: candidate {net}", file=sys.stderr)
        if net not in observed:
            observed.append(net)
if observed:
    if os.environ.get("ALLOW_OBSERVED") == "1":
        print("--allow-observed: adding " + ", ".join(observed), file=sys.stderr)
        extras.extend(observed)
    else:
        print("Not added. Confirm each is the compute-pool NAT (docs/spcs-nat.md), then pass --nat-cidr <cidr> "
              "(or --allow-observed).", file=sys.stderr)

nat_only = os.environ.get("NAT_ONLY") == "1"
if nat_only:
    # A NAT-only policy keeps none of the Cloudflare ranges, even if an earlier run put them there.
    extras = [c for c in extras if c not in cf_set]
    cf = []
cf_nets = [ipaddress.ip_network(c) for c in cf]
keep, seen = [], set()
for cidr in cf + extras:
    if cidr in seen:
        continue
    net = ipaddress.ip_network(cidr)
    if net.version != 4:
        continue
    if cidr not in cf_set and any(net.subnet_of(c) for c in cf_nets):
        continue  # already covered by a Cloudflare range
    seen.add(cidr)
    keep.append(cidr)
if not keep:
    sys.exit("merged IP list is empty" + (" (--nat-only needs --nat-cidr)" if nat_only else ""))
print(", ".join(f"'{c}'" for c in keep))
PY
  )"
  [[ -n "$ip_list" ]] || die "could not build ALLOWED_IP_LIST"

  local param cur_level cur_value
  param="$(_svc_sql --format json -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${USER_NAME}" 2>/dev/null || true)"
  cur_level="$(_svc_json_field level <<<"$param")"
  cur_value="$(_svc_json_field value <<<"$param")"
  if [[ "$cur_level" == USER && -n "$cur_value" && "$(printf '%s' "$cur_value" | tr '[:lower:]' '[:upper:]')" != "$(printf '%s' "$POLICY" | tr '[:lower:]' '[:upper:]')" ]]; then
    if [[ "$replace" == 0 ]]; then
      echo -e "${YELLOW}${USER_NAME} already has the user-level policy ${cur_value}; leaving it.${NC}"
      echo "Check that it allows the needed ranges (DESCRIBE NETWORK POLICY ${cur_value}) or re-run with --replace."
      return 0
    fi
    echo "Replacing user-level policy ${cur_value} with ${POLICY}"
  fi

  local comment="${POLICY_COMMENT:-SPCS egress for the ${HOST_PREFIX} service user}"
  comment="${comment//\'/}"
  local -a stmts=(
    "CREATE NETWORK POLICY IF NOT EXISTS ${POLICY} ALLOWED_IP_LIST = (${ip_list}) COMMENT = '${comment}'"
    "ALTER NETWORK POLICY ${POLICY} SET ALLOWED_IP_LIST = (${ip_list})"
    "ALTER USER ${USER_NAME} SET NETWORK_POLICY = ${POLICY}"
  )
  if [[ "$apply" == 0 ]]; then
    echo; echo "Dry run. SQL that --apply would run:"
    printf '  %s;\n' "${stmts[@]}"
    return 0
  fi
  local s
  for s in "${stmts[@]}"; do _svc_sql -q "$s" >/dev/null || die "failed: ${s%%(*}"; done
  echo -e "${GREEN}✓${NC} ${USER_NAME} now uses ${POLICY} ($( (( nat_only )) && echo 'SPCS NAT only' || echo 'Cloudflare IPv4 + SPCS NAT extras'); account policy unchanged)"
}
