#!/usr/bin/env bash
# Mint the edge's service PAT on AGENTS_SLACK_SVC with ROLE_RESTRICTION = AGENTS_SLACK_USER and save it to
# apps/slack/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is
# already set or the token already exists, unless --replace (which removes the old token first). Never
# echoes the token.
#   bash apps/slack/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
CONN=""; USER_NAME="AGENTS_SLACK_SVC"; DAYS=90; APPLY=0; REPLACE=0
PAT_NAME="AGENTS_SLACK_INGRESS_PAT"; ROLE="AGENTS_SLACK_USER"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --user) USER_NAME="${2:?--user needs a value}"; shift 2 ;;
    --days) DAYS="${2:?--days needs a number}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --replace) REPLACE=1; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"
[[ "$USER_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "user \"$USER_NAME\" is not a plain identifier"
[[ "$DAYS" =~ ^[0-9]+$ ]] && (( DAYS >= 1 && DAYS <= 365 )) || die "--days must be 1-365"

ADD="ALTER USER ${USER_NAME} ADD PROGRAMMATIC ACCESS TOKEN ${PAT_NAME} ROLE_RESTRICTION = '${ROLE}' DAYS_TO_EXPIRY = ${DAYS} COMMENT = 'Slack edge -> SPCS ingress'"
REMOVE="ALTER USER ${USER_NAME} REMOVE PROGRAMMATIC ACCESS TOKEN ${PAT_NAME}"

if [[ -n "$(envval SPCS_PAT)" && "$REPLACE" == 0 ]]; then
  die "SPCS_PAT is already set in $ENV_FILE; pass --replace to mint a new one (the old token is removed)"
fi
if (( APPLY == 0 )); then
  step "Plan (pass --apply to run):"
  (( REPLACE )) && info "  ${REMOVE};   (only if ${PAT_NAME} exists)"
  info "  ${ADD};"
  info "  then write SPCS_PAT to ${ENV_FILE}"
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

existing="$(snow_sql --silent --format json -q "SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER ${USER_NAME}")" \
  || die "could not list PATs for ${USER_NAME}"
if PAT_NAME="$PAT_NAME" python3 -c 'import json,os,sys; sys.exit(0 if any(str(r.get("name","")).upper()==os.environ["PAT_NAME"] for r in json.loads(sys.stdin.read() or "[]")) else 1)' <<<"$existing"; then
  (( REPLACE )) || die "${PAT_NAME} already exists on ${USER_NAME}; pass --replace to remove and re-mint it"
  step "Removing the existing ${PAT_NAME}"
  snow_sql --silent -q "$REMOVE" >/dev/null || die "failed to remove ${PAT_NAME}"
fi

step "Minting ${PAT_NAME} (ROLE_RESTRICTION=${ROLE}, ${DAYS} days)"
TMP_OUT="$(mktemp)"; TMP_ENV=""
trap 'rm -f "$TMP_OUT"; [[ -n "$TMP_ENV" ]] && rm -f "$TMP_ENV"' EXIT
chmod 600 "$TMP_OUT"
snow_sql --silent --format json -q "$ADD" > "$TMP_OUT" || die "failed to mint ${PAT_NAME}"
SYNC_VAL="$(python3 - "$TMP_OUT" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
row = rows[0] if isinstance(rows, list) and rows else {}
tok = row.get("token_secret") or row.get("TOKEN_SECRET") or ""
if not tok:
    sys.exit("no token_secret in the response")
print(tok)
PY
)" || die "could not read the minted token"
export SYNC_VAL

TMP_ENV="$(mktemp "${ENV_FILE}.XXXXXX")"
chmod 600 "$TMP_ENV"
SYNC_KEY=SPCS_PAT awk '
  BEGIN { k = ENVIRON["SYNC_KEY"]; v = ENVIRON["SYNC_VAL"]; done = 0 }
  {
    line = $0
    sub(/^[ \t]+/, "", line)
    if (!done && index(line, k) == 1 && substr(line, length(k) + 1) ~ /^[ \t]*=/) { print k "=" v; done = 1; next }
    print
  }
  END { if (!done) print k "=" v }
' "$ENV_FILE" > "$TMP_ENV"
mv "$TMP_ENV" "$ENV_FILE"; TMP_ENV=""
chmod 600 "$ENV_FILE"
unset SYNC_VAL
info "saved SPCS_PAT to $ENV_FILE; push it to the edge with set-edge-secrets.sh"
echo "ok"
