#!/usr/bin/env bash
# Deploy packages/powerbi-edge as a Cloudflare Worker. --public (default) or --privatelink (SPCS_VPC binding).
# pages.dev hosts are rejected by the visual packager's https-origin rule; use a Workers/custom domain.
set -euo pipefail
MODE=public
for a in "$@"; do
  case "$a" in
    --privatelink) MODE=privatelink ;;
    --public) MODE=public ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 1 ;;
  esac
done
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT/packages/powerbi-edge"
if [[ "$MODE" == "privatelink" ]]; then
  grep -q REPLACE_WITH_VPC_SERVICE_ID wrangler.jsonc && { echo "set the SPCS_VPC service_id in packages/powerbi-edge/wrangler.jsonc first" >&2; exit 1; }
  npx wrangler deploy --env privatelink
else
  npx wrangler deploy
fi
