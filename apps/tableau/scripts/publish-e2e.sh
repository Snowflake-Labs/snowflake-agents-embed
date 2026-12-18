#!/usr/bin/env bash
# Publish the per-mode e2e workbook and record its Overview URL in the mode's overlay.
#   bash apps/tableau/scripts/publish-e2e.sh <mode> [--base <workbook>] [--dry-run]
#
# <mode> names an overlay apps/tableau/.env.e2e.<mode> (written by e2e-stack.sh up, or by hand for the Node edge).
# Downloads the published --base workbook (default Superstore-snowflake-agents), points its extension zones at
# the overlay's TABLEAU_EDGE_URL, and publishes it as <base>-<mode> (overwrite). The base is never modified,
# and its data connections (including key-pair ones, which REST cannot set) carry over unchanged.
# Then sets TABLEAU_CLOUD_URL in the overlay. Never prints secrets.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=lib/env.sh
source "$ROOT/scripts/lib/env.sh"

die() { echo "publish-e2e: $*" >&2; exit 1; }

MODE=""; BASE="${E2E_BASE_WORKBOOK:-Superstore-snowflake-agents}"; DRY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="${2:?}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [[ -z "$MODE" ]] || die "one mode only"; MODE="$1"; shift ;;
  esac
done
[[ "$MODE" =~ ^[a-z][a-z0-9-]*$ ]] || die "usage: publish-e2e.sh <mode> [--base <workbook>] [--dry-run]"

OVERLAY="$ROOT/apps/tableau/.env.e2e.${MODE}"
[[ -f "$OVERLAY" ]] || die "missing $OVERLAY (run e2e-stack.sh $MODE up first)"
EDGE="$(ENV_FILE="$OVERLAY" envval TABLEAU_EDGE_URL)"
EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]] || die "TABLEAU_EDGE_URL in $OVERLAY must be a bare https origin"
[[ "$EDGE" != *.pages.dev ]] || die "pages.dev hosts are not supported; use the Worker host"
NAME="${BASE}-${MODE}"

echo "Template: $BASE"
echo "Publish:  $NAME"
echo "Edge:     $EDGE"
if [[ "$DRY" == 1 ]]; then echo "dry run: nothing published"; exit 0; fi

# external-oauth reads the Tableau user from a TableauServerUsername workbook parameter; it must equal the Entra upn.
SU=()
if [[ "$(ENV_FILE="$OVERLAY" envval TABLEAU_AUTH_MODE)" == external-oauth || "$MODE" == external-oauth ]]; then
  UPN="$(ENV_FILE="$OVERLAY" envval ENTRA_TEST_USERNAME)"
  [[ -n "$UPN" ]] || UPN="$(ENV_FILE="$ROOT/apps/tableau/.env.test" envval ENTRA_TEST_USERNAME)"
  [[ -n "$UPN" ]] || die "ENTRA_TEST_USERNAME missing in $OVERLAY or .env.test (needed for the TableauServerUsername parameter)"
  SU=(--server-username "$UPN")
fi
out="$(python3 "$ROOT/apps/tableau/scripts/publish-workbook.py" --env "$OVERLAY" \
  --from-published "$BASE" --edge-url "$EDGE" --name "$NAME" ${SU[@]+"${SU[@]}"})" || die "publish failed"

url="$(PUBLISH_JSON="$out" python3 -c '
import json, os, sys
d = json.loads(os.environ["PUBLISH_JSON"])
views = [v for v in d["views"] if v["name"] == "Overview"]
if not views:
    sys.exit("no Overview view in " + d["workbook"]["name"])
# REST contentUrl is <workbook>/sheets/<view>; the browser path drops /sheets.
content = views[0]["contentUrl"].replace("/sheets/", "/", 1)
host, site = d["host"], d["site"]
print(f"{host}/#/site/{site}/views/{content}")
print("replaced edges: " + ", ".join(d["template"]["replacedEdges"]), file=sys.stderr)
')" || die "could not find the Overview view"

printf '%s' "$url" | python3 -c '
import sys
from pathlib import Path
path, key, val = Path(sys.argv[1]), "TABLEAU_CLOUD_URL", sys.stdin.read()
lines = [ln for ln in path.read_text().splitlines() if not ln.strip().startswith(key + "=")]
lines.append(f"{key}={val}")
path.write_text("\n".join(lines) + "\n")
' "$OVERLAY"
chmod 600 "$OVERLAY"
echo "Overview: $url"
echo "set TABLEAU_CLOUD_URL in ${OVERLAY#"$ROOT"/}"
