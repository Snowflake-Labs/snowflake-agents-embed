#!/usr/bin/env bash
# Build and deploy the Work Zone plugin and card to a BTP Cloud Foundry space (mbt + cf deploy).
#   deploy-btp.sh [--dry-run]            build the MTA and deploy it
#   deploy-btp.sh --refresh-keys [--write]   read the subaccount's XSUAA verification keys into SAP_XSUAA_JWKS (print, or
#                                            store in apps/sap/.env with --write); run set-edge-secrets.sh afterwards
#   --dry-run  print the plan and build nothing
# Needs: mbt, cf (with the multiapps plugin) logged in to the trial space, zip, node. Reads only apps/sap/.env
# (SAP_EDGE_URL, BTP_CF_API, BTP_CF_ORG, BTP_CF_SPACE). The edge URL is rendered into a temporary extension descriptor,
# never into git. Touches BTP, so ask before running it; the Content Manager steps are yours (docs/sap/sap-install.md).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
BTP="$ROOT/apps/sap/btp"
REFRESH=0; WRITE=0; DRY=0
for a in "$@"; do
  case "$a" in
    --refresh-keys) REFRESH=1 ;;
    --write) WRITE=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
(( WRITE == 0 || REFRESH == 1 )) || die "--write only goes with --refresh-keys"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/sap/.env.example)"
EDGE="$(envval SAP_EDGE_URL)"; EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SAP_EDGE_URL must be a bare https origin"

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed"; }

if (( REFRESH == 1 )); then
  need cf; need python3
  step "Reading the XSUAA verification keys of service sfagents-uaa"
  KEY="$(cf service-key sfagents-uaa sfagents-uaa-key 2>/dev/null | sed '1,2d')" || die "no service key sfagents-uaa-key: deploy first"
  JWKS="$(printf '%s' "$KEY" | python3 -I -c '
import json, sys, urllib.request
k = json.load(sys.stdin)["credentials"]
with urllib.request.urlopen(k["url"].rstrip("/") + "/token_keys", timeout=20) as r:
    print(json.dumps({"keys": json.load(r)["keys"]}, separators=(",", ":")))
')" || die "could not read the token keys"
  printf '%s' "$KEY" | python3 -I -c '
import json, sys
k = json.load(sys.stdin)["credentials"]
print("SAP_XSUAA_ISSUER=" + k["url"].rstrip("/") + "/oauth/token", file=sys.stderr)
print("SAP_XSUAA_AUDIENCE=" + k["clientid"], file=sys.stderr)
'
  if (( WRITE == 0 )); then echo "$JWKS"; exit 0; fi
  python3 -I - "$ENV_FILE" "$JWKS" <<'PY'
import sys
path, jwks = sys.argv[1], sys.argv[2]
lines, done = open(path).read().split("\n"), False
out = []
for l in lines:
    if l.startswith("SAP_XSUAA_JWKS="):
        l, done = "SAP_XSUAA_JWKS=" + jwks, True
    out.append(l)
if not done:
    out.append("SAP_XSUAA_JWKS=" + jwks)
open(path, "w").write("\n".join(out))
PY
  step "SAP_XSUAA_JWKS written. Set SAP_XSUAA_ISSUER and SAP_XSUAA_AUDIENCE from the service key (url/oauth/token, clientid), then run set-edge-secrets.sh"
  exit 0
fi

step "Plan: build $BTP/mta.yaml and deploy it; the edge destination points at $EDGE"
info "target: $(envval BTP_CF_API) / $(envval BTP_CF_ORG) / $(envval BTP_CF_SPACE)"
(( DRY == 0 )) || exit 0
need mbt; need cf; need zip; need node
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
step "Syncing the shared UI5 modules"
node "$BTP/sync-bridge.mjs"
step "Rendering the edge URL into a temporary extension descriptor"
printf '_schema-version: "3.2"\nID: sfagents-workzone-ext\nextends: sfagents-workzone\nparameters:\n  edge-url: %s\n' "$EDGE" >"$WORK/edge.mtaext"
step "Building the MTA"
( cd "$BTP" && mbt build -t "$WORK" )
step "Deploying (cf deploy)"
cf deploy "$WORK"/*.mtar -e "$WORK/edge.mtaext" -f
step "Deployed. Next: set the XSUAA keys (deploy-btp.sh --refresh-keys --write), push the edge secrets, then do the Content Manager steps"
