#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress reach Snowflake as the Tableau PAT user.
#
#   bash apps/tableau/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME]
#     [--nat-cidr CIDR] [--allow-observed] [--apply] [--replace]
#
# The edge Worker calls SPCS ingress from Cloudflare IPs; the container then calls Snowflake/Cortex
# from the compute-pool public NAT. A user-level policy that lists only Cloudflare ranges lets ingress
# through and then 390422s the Cortex hop. This policy therefore includes:
#   - https://www.cloudflare.com/ips-v4
#   - the SPCS NAT CIDRs you pass with --nat-cidr. IPs that LOGIN_HISTORY shows as blocked (390422)
#     for this user are only printed as candidates; --allow-observed adds their /24s. Anyone can cause
#     a 390422 row for this user, so check each candidate is the compute-pool NAT before adding it.
#   - extra CIDRs already on AGENTS_TABLEAU_INGRESS_POLICY so a re-run does not drop the NAT range
# Account-level policies are never touched.

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/tableau/.env}"
POLICY="AGENTS_TABLEAU_INGRESS_POLICY"
CONN=""; USER_NAME=""; APPLY=0; REPLACE=0; ALLOW_OBSERVED=0; NAT_CIDRS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --user) USER_NAME="${2:?--user needs a value}"; shift 2 ;;
    --nat-cidr) NAT_CIDRS+=("${2:?--nat-cidr needs a CIDR}"); shift 2 ;;
    --allow-observed) ALLOW_OBSERVED=1; shift ;;
    --apply) APPLY=1; shift ;;
    --replace) REPLACE=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

if [[ -z "$USER_NAME" ]]; then
  [[ -f "$ENV_FILE" ]] || die "no apps/tableau/.env found (or pass --user)"
  # shellcheck source=lib/env.sh
  source "${REPO_ROOT}/scripts/lib/env.sh"
  USER_NAME="$(envval SNOWFLAKE_USER)"
fi
[[ -n "$USER_NAME" ]] || die "SNOWFLAKE_USER is not set in apps/tableau/.env (or pass --user)"
[[ "$USER_NAME" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "user \"${USER_NAME}\" is not a plain Snowflake identifier"
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v curl >/dev/null || die "curl not found on PATH"

sql() {
  if [[ -n "$CONN" ]]; then snow sql -c "$CONN" --silent --enable-templating none "$@"
  else snow sql --silent --enable-templating none "$@"; fi
}
json_field() { python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0][sys.argv[1]] if d else '')" "$1" 2>/dev/null || true; }

ranges="$(curl -fsS -m 20 https://www.cloudflare.com/ips-v4)" || die "could not fetch https://www.cloudflare.com/ips-v4"
ranges="$(tr -d '\r' <<<"$ranges" | sed '/^[[:space:]]*$/d')"
[[ -n "$ranges" ]] || die "Cloudflare IP list is empty"
while IFS= read -r cidr; do
  [[ "$cidr" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || die "unexpected line in the Cloudflare IP list: ${cidr}"
done <<<"$ranges"
account="$(sql --format json -q "SELECT CURRENT_ACCOUNT_NAME() AS A" | json_field A)"
[[ -n "$account" ]] || die "could not query Snowflake; check the snow connection"
echo "Snowflake account: ${account}"
echo "PAT user:          ${USER_NAME}"

existing="$(sql --format json -q "DESCRIBE NETWORK POLICY ${POLICY}" 2>/dev/null || echo '[]')"
blocked="$(sql --format json -q "SELECT DISTINCT client_ip AS CLIENT_IP FROM TABLE(SNOWFLAKE.INFORMATION_SCHEMA.LOGIN_HISTORY(RESULT_LIMIT => 1000)) WHERE user_name = '${USER_NAME}' AND error_code = 390422" 2>/dev/null || echo '[]')"
ip_list="$(
  CF_RANGES="$ranges" EXISTING_JSON="$existing" BLOCKED_JSON="$blocked" ALLOW_OBSERVED="$ALLOW_OBSERVED" \
  NAT_CIDRS="$(printf '%s\n' "${NAT_CIDRS[@]+"${NAT_CIDRS[@]}"}")" \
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

def public_v4(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return ip.version == 4 and not (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified
    )

cf = parse_cidrs(os.environ.get("CF_RANGES", ""))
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
# Blocked logins are evidence, not proof, of the pool NAT: anyone can make a 390422 row for this
# user. Print them as candidates and add them only with --allow-observed.
observed = []
for row in blocked:
    ip = str(row.get("CLIENT_IP") or row.get("client_ip") or "")
    if public_v4(ip):
        net = str(ipaddress.ip_network(f"{ip}/24", strict=False))
        print(f"Blocked login (390422) from {ip}: candidate {net}", file=sys.stderr)
        if net not in observed:
            observed.append(net)
if observed:
    if os.environ.get("ALLOW_OBSERVED") == "1":
        print("--allow-observed: adding " + ", ".join(observed), file=sys.stderr)
        extras.extend(observed)
    else:
        print("Not added. Confirm each is the compute-pool NAT, then pass --nat-cidr <cidr> (or --allow-observed).",
              file=sys.stderr)

cf_nets = [ipaddress.ip_network(c) for c in cf]
keep = []
seen = set()
for cidr in cf + extras:
    if cidr in seen:
        continue
    net = ipaddress.ip_network(cidr)
    if net.version != 4:
        continue
    if net not in cf_nets and any(net.subnet_of(c) or c.subnet_of(net) for c in cf_nets):
        # already covered by a Cloudflare range
        if any(net.subnet_of(c) for c in cf_nets):
            continue
    seen.add(cidr)
    keep.append(cidr)
if not keep:
    sys.exit("merged IP list is empty")
print(", ".join(f"'{c}'" for c in keep))
PY
)"
[[ -n "$ip_list" ]] || die "could not build ALLOWED_IP_LIST"

param="$(sql --format json -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${USER_NAME}" 2>/dev/null || true)"
cur_level="$(json_field level <<<"$param")"
cur_value="$(json_field value <<<"$param")"

if [[ "$cur_level" == USER && -n "$cur_value" && "$cur_value" != "$POLICY" ]]; then
  if [[ "$REPLACE" == 0 ]]; then
    echo -e "${YELLOW}${USER_NAME} already has the user-level policy ${cur_value}; leaving it.${NC}"
    echo "Check that it allows the Cloudflare ranges (DESCRIBE NETWORK POLICY ${cur_value}) or re-run with --replace."
    exit 0
  fi
  echo "Replacing user-level policy ${cur_value} with ${POLICY}"
fi

stmts=(
  "CREATE NETWORK POLICY IF NOT EXISTS ${POLICY} ALLOWED_IP_LIST = (${ip_list}) COMMENT = 'Cloudflare + SPCS NAT egress for the Agents Tableau edge'"
  "ALTER NETWORK POLICY ${POLICY} SET ALLOWED_IP_LIST = (${ip_list})"
  "ALTER USER ${USER_NAME} SET NETWORK_POLICY = ${POLICY}"
)

if [[ "$APPLY" == 0 ]]; then
  echo; echo "Dry run. SQL that --apply would run:"
  printf '  %s;\n' "${stmts[@]}"
  exit 0
fi
for s in "${stmts[@]}"; do sql -q "$s" >/dev/null || die "failed: ${s%%(*}"; done
echo -e "${GREEN}✓${NC} ${USER_NAME} now uses ${POLICY} (Cloudflare IPv4 + SPCS NAT extras; account policy unchanged)"
