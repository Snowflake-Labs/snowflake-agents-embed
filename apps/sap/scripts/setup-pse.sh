#!/usr/bin/env bash
# Pin the SAP system's JWT signing key in the edge: reads the certificate from the ICF /issuer route (PSE ZSFAGT, created by
# the first JWT request) and builds SAP_JWT_ISSUERS. A key already listed for the issuer stays, so a rotated key keeps working
# until its tokens expire (2 minutes).
#   setup-pse.sh [--write]
#   --write   store the value as SAP_JWT_ISSUERS in apps/sap/.env (default: print it)
# Run set-edge-secrets.sh afterwards to push it to the Worker.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
WRITE=0
case "${1:-}" in --write) WRITE=1 ;; -h|--help) sed -n '2,9p' "$0"; exit 0 ;; "") ;; *) die "unknown argument: $1" ;; esac
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found"
cd "$ROOT"
VALUE="$(npx --no-install tsx apps/sap/scripts/lib/issuers.mts "$(envval SAP_JWT_ISSUERS)")" || die "could not read /issuer (is deploy-abap.sh --create done?)"
if (( WRITE == 0 )); then echo "$VALUE"; exit 0; fi
python3 -I - "$ENV_FILE" "$VALUE" <<'PY'
import sys
path, value = sys.argv[1], sys.argv[2]
lines = open(path).read().split("\n")
out, done = [], False
for l in lines:
    if l.startswith("SAP_JWT_ISSUERS="):
        l, done = "SAP_JWT_ISSUERS=" + value, True
    out.append(l)
if not done:
    out.append("SAP_JWT_ISSUERS=" + value)
open(path, "w").write("\n".join(out))
PY
step "SAP_JWT_ISSUERS written to $(basename "$ENV_FILE")"
