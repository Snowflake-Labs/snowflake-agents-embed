#!/usr/bin/env bash
# Write a working copy of the sample workbook for your Snowflake account and edge.
#
#   ./make-workbook.sh --account-url https://<org-account>.snowflakecomputing.com \
#                      --edge-url https://<TAB_BASE_HOST>
#   ./make-workbook.sh --account-url <org-account> --edge-url https://<TAB_BASE_HOST> --twbx
#   ./make-workbook.sh ... --out /path/to/superstore.twb
#
# Reads superstore-snowflake-agents/superstore-snowflake-agents.twb, replaces the
# placeholder server (account.snowflakecomputing.com, 6 uses) and edge
# (https://your-edge.example.com, 15 uses), and writes
# superstore-snowflake-agents/superstore-snowflake-agents.local.twb (gitignored),
# next to Image/ so the workbook's relative image paths resolve.
# --twbx also packages the output with Image/ into a .twbx next to it, for publishing.
# The committed .twb is never modified.
set -euo pipefail
CALLER_PWD="$PWD"
cd "$(dirname "$0")"

SRC_DIR="superstore-snowflake-agents"
SRC="$SRC_DIR/superstore-snowflake-agents.twb"
OUT="$SRC_DIR/superstore-snowflake-agents.local.twb"
PH_HOST="account.snowflakecomputing.com"
PH_EDGE="https://your-edge.example.com"
ACCOUNT=""
EDGE=""
TWBX=0

die() { echo "make-workbook: $*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --account-url) ACCOUNT="${2:-}"; shift 2 ;;
    --edge-url)    EDGE="${2:-}"; shift 2 ;;
    --out)         OUT="${2:-}"; [[ "$OUT" == /* ]] || OUT="$CALLER_PWD/$OUT"; shift 2 ;;
    --twbx)        TWBX=1; shift ;;
    -h|--help)     sed -n '2,15p' "$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$ACCOUNT" ]] || die "--account-url is required"
[[ -n "$EDGE" ]] || die "--edge-url is required"
[[ -f "$SRC" ]] || die "missing $SRC"

# Account: a URL, a bare host or an account identifier -> <org-account>.snowflakecomputing.com.
host="$(printf '%s' "$ACCOUNT" | tr '[:upper:]' '[:lower:]')"
if [[ "$host" == *://* ]]; then
  [[ "$host" == https://* ]] || die "account URL must be https, got '$ACCOUNT'"
  host="${host#https://}"
  host="${host%%/*}"
  [[ "$host" == *.snowflakecomputing.com ]] || die "account URL must be a snowflakecomputing.com host, got '$ACCOUNT'"
fi
host="${host%/}"
host="${host//_/-}"
[[ "$host" == *.snowflakecomputing.com ]] || host="$host.snowflakecomputing.com"
[[ "$host" =~ ^[a-z0-9][a-z0-9.-]*\.snowflakecomputing\.com$ ]] \
  || die "account must be <org-account>.snowflakecomputing.com, got '$ACCOUNT'"
[[ "$host" != "$PH_HOST" ]] || die "account is still the placeholder $PH_HOST"

# Edge: https origin (http only for localhost); a trailing / or /index.html is dropped.
edge="$(printf '%s' "$EDGE" | tr '[:upper:]' '[:lower:]')"
edge="${edge%/}"
edge="${edge%/index.html}"
if [[ "$edge" =~ ^https://([a-z0-9.-]+)(:[0-9]+)?$ ]]; then
  edge_host="${BASH_REMATCH[1]}"
elif [[ "$edge" =~ ^http://(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]; then
  edge_host="${BASH_REMATCH[1]}"
else
  die "edge must be a bare https origin such as https://<TAB_BASE_HOST>, got '$EDGE'"
fi
[[ "$edge_host" != *pages.dev ]] || die "pages.dev hosts are not supported; use the Worker host"
[[ "$edge" != "$PH_EDGE" ]] || die "edge is still the placeholder $PH_EDGE"

src_abs="$(cd "$SRC_DIR" && pwd)/$(basename "$SRC")"
out_dir="$(dirname "$OUT")"
[[ -d "$out_dir" ]] || die "output folder $out_dir does not exist"
out_abs="$(cd "$out_dir" && pwd)/$(basename "$OUT")"
[[ "$out_abs" != "$src_abs" ]] || die "--out must not be the committed $SRC"
[[ "$OUT" == *.twb ]] || die "--out must end in .twb"

count() { grep -o "$1" "$2" | wc -l | tr -d ' '; }
# Anchored so a real host that contains the placeholder text (myaccount...) still checks clean.
ANY_EDGE="https://your-edge\.example\.com/"
ANY_HOST="['/]account\.snowflakecomputing\.com'"
n_edge="$(count "$ANY_EDGE" "$SRC")"
n_host="$(count "$ANY_HOST" "$SRC")"
[[ "$n_edge" == 15 && "$n_host" == 6 ]] \
  || die "$SRC has $n_edge edge and $n_host server placeholders, expected 15 and 6"

tmp="$(mktemp "$out_dir/.make-workbook.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
sed -e "s|https://your-edge\.example\.com/|$edge/|g" \
    -e "s|\(['/]\)account\.snowflakecomputing\.com'|\1$host'|g" "$SRC" > "$tmp"
[[ "$(count "$ANY_EDGE" "$tmp")" == 0 && "$(count "$ANY_HOST" "$tmp")" == 0 ]] \
  || die "placeholders remain after substitution"
chmod 644 "$tmp"
mv "$tmp" "$OUT"
trap - EXIT

echo "Server: $host"
echo "Edge:   $edge"
echo "Wrote   $OUT"

if [[ "$TWBX" == 1 ]]; then
  [[ -d "$out_dir/Image" ]] || die "--twbx needs Image/ next to $OUT"
  twbx="${OUT%.twb}.twbx"
  rm -f "$twbx"
  (cd "$out_dir" && zip -qX -r "$(basename "$twbx")" "$(basename "$OUT")" Image -x '*.DS_Store')
  echo "Wrote   $twbx"
fi
