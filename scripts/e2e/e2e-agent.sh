#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Per-run e2e agent SUPERSTORE.AGENTS.E2E_<RUN>: a copy of the shared Superstore agent with its full tool surface.
#   bash scripts/e2e/e2e-agent.sh <run> up|down|status|fqn --host teams|tableau|sigma|slack|jira [--roles R1,R2] [--manifest <file>] [-c <conn>]
# up    creates the agent (refuses an existing one), grants USAGE to --roles and to every role holding USAGE on
#       SUPERSTORE_360_AGENT, records it in the run manifest and writes e2e/results/capabilities.json (thinking,
#       skill, mcp, codeExecution) for the feature specs.
# down  drops it (only when the run manifest lists it). status prints exists/missing. fqn prints the name.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"

RUN=""; ACTION=""; HOST=""; ROLES=""; CONN=""; MANIFEST_OVERRIDE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    up|down|status|fqn) ACTION="$1"; shift ;;
    --host) HOST="${2:?}"; shift 2 ;;
    --roles) ROLES="${2:?}"; shift 2 ;;
    --manifest) MANIFEST_OVERRIDE="${2:?}"; shift 2 ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [[ -z "$RUN" ]] || die "only one run id allowed"; RUN="$1"; shift ;;
  esac
done
[[ -n "$RUN" && -n "$ACTION" ]] || die "usage: e2e-agent.sh <run> up|down|status|fqn --host teams|tableau|sigma|slack|jira"
require_run_id "$RUN"
U="$(printf '%s' "$RUN" | tr '[:lower:]' '[:upper:]')"
NAME="E2E_${U}"
FQN="SUPERSTORE.AGENTS.${NAME}"
[[ "$NAME" =~ ^E2E_[A-Z0-9]{1,8}$ ]] || die "bad agent name ${NAME}"

if [[ "$ACTION" == fqn ]]; then printf '%s\n' "$FQN"; exit 0; fi

case "$HOST" in
  teams|tableau|sigma|slack|jira) MANIFEST_FILE="$ROOT/apps/${HOST}/.e2e/${RUN}.manifest" ;;
  *) die "--host teams|tableau|sigma|slack|jira is required" ;;
esac
[[ -z "$MANIFEST_OVERRIDE" ]] || MANIFEST_FILE="$MANIFEST_OVERRIDE"
SQL_DIR="$ROOT/examples/superstore-360/sql/e2e"
# The agent e2e_agent.sql copies.
SOURCE_AGENT=SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT
CAPS="$ROOT/e2e/results/capabilities.json"

exists() {
  snow_sql --format json -q "SHOW AGENTS LIKE '${NAME}' IN SCHEMA SUPERSTORE.AGENTS" 2>/dev/null | grep -qi "\"${NAME}\""
}
run_file() { sed "s/__E2E_AGENT__/${NAME}/g" "$1" > "$2"; snow_sql --silent -f "$2" >/dev/null; }

case "$ACTION" in
  status) if exists; then echo "exists ${FQN}"; else echo "missing ${FQN}"; fi ;;
  up)
    if exists; then
      grep -qF "$(printf 'agent\t%s' "$FQN")" "$MANIFEST_FILE" 2>/dev/null \
        || die "${FQN} already exists and is not in this run's manifest; refusing to reuse it"
      info "${FQN} already created by this run"
    else
      step "creating ${FQN}"
      T="$(mktemp)"; trap 'rm -f "$T"' EXIT
      manifest_add agent "$FQN" snowflake
      run_file "$SQL_DIR/e2e_agent.sql" "$T"
    fi
    # The copy gets the shared agent's USAGE grants as well as --roles: the signed-in user's token runs as a host role
    # (OAUTH_ROLE, the scope's session:role, or the user's DEFAULT_ROLE), and without USAGE Cortex answers 399513.
    shared="$(snow_sql --format json -q "SHOW GRANTS ON AGENT ${SOURCE_AGENT}" 2>/dev/null | python3 -c '
import json, sys
try: rows = json.load(sys.stdin)
except ValueError: rows = []
print(",".join(r["grantee_name"] for r in rows if r.get("privilege") == "USAGE" and r.get("granted_to") == "ROLE"))
')" || shared=""
    [[ -n "$shared" ]] || warn "no USAGE grants read from ${SOURCE_AGENT}; only --roles can use ${FQN}"
    ROLES="${ROLES:+${ROLES},}${shared}"
    IFS=',' read -ra RL <<<"$ROLES"
    for r in ${RL[@]+"${RL[@]}"}; do
      [[ "$r" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "role \"$r\" must be an unquoted identifier"
      snow_sql -q "GRANT USAGE ON AGENT ${FQN} TO ROLE ${r}" >/dev/null
    done
    step "capabilities"
    mkdir -p "$(dirname "$CAPS")"
    snow_sql --silent --format json -q "DESCRIBE AGENT ${FQN}" \
      | python3 -c '
import json, sys
fqn = sys.argv[1]
row = json.load(sys.stdin)[0]
spec = json.loads(row.get("agent_spec") or "{}")
tools = [t.get("tool_spec", {}) for t in spec.get("tools", [])]
skills = [s.get("name") for s in spec.get("skills", []) if s.get("name")]
caps = {
  "thinking": True,
  "codeExecution": any(t.get("type") == "code_execution" for t in tools),
  "skill": skills[0] if skills else None,
  "mcp": bool(spec.get("mcp_servers")),
  "agentFqn": fqn,
}
json.dump(caps, open(sys.argv[2], "w"), indent=2)
print(json.dumps(caps))
' "$FQN" "$CAPS"
    ;;
  down)
    require_e2e_name "$NAME"
    grep -qF "$(printf 'agent\t%s' "$FQN")" "$MANIFEST_FILE" 2>/dev/null || { info "${FQN} is not in the run manifest; nothing to drop"; exit 0; }
    step "dropping ${FQN}"
    T="$(mktemp)"; trap 'rm -f "$T"' EXIT
    run_file "$SQL_DIR/e2e_agent_drop.sql" "$T"
    ;;
esac
