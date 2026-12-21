#!/usr/bin/env bash
# Render the org metadata from .env into a temp copy of force-app (the tracked placeholders stay untouched),
# build the static resource, deploy to $SF_ORG_ALIAS and run the Apex tests.
#   deploy-sfdc.sh [--dry-run] [--no-build] [--no-tests]
# --dry-run renders and validates (sf project deploy validate) without deploying; with no sf CLI or no
# logged-in org it only renders. SF_ORG_ALIAS is required; SNOWFLAKE_AGENTS_ROLE defaults to AGENTS_SFDC_USER.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/apps/salesforce/scripts/lib/sf.sh"

DRY=0; BUILD=1; TESTS=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --no-build) BUILD=0; shift ;;
    --no-tests) TESTS=0; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found"

AUTH_MODE="$(envval SALESFORCE_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-external-oauth}"
case "$AUTH_MODE" in external-oauth|pat|keypair-service) ;; *) die "SALESFORCE_AUTH_MODE=$AUTH_MODE (expected external-oauth, pat or keypair-service)" ;; esac
EDGE_URL="$(envval SALESFORCE_EDGE_URL)"; EDGE_URL="${EDGE_URL%/}"
ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)"
ISSUER="$(envval SALESFORCE_JWT_ISSUER)"
ROLE="$(envval SNOWFLAKE_AGENTS_ROLE)"; ROLE="${ROLE:-AGENTS_SFDC_USER}"
AGENT="$(envval DEFAULT_AGENT_FQN)"
require_sf_alias; ALIAS="$SF_ORG_ALIAS"
[[ "$EDGE_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SALESFORCE_EDGE_URL must be a bare https origin (got '${EDGE_URL}')"
[[ -n "$ACCOUNT" ]] || die "SNOWFLAKE_ACCOUNT is not set"
if [[ "$AUTH_MODE" == external-oauth ]]; then
  [[ "$ISSUER" =~ ^https://[A-Za-z0-9.-]+$ ]] || die "SALESFORCE_JWT_ISSUER must be your My Domain https URL"
fi
case "$ACCOUNT" in https://*) ACCOUNT_URL="$ACCOUNT" ;; *) ACCOUNT_URL="https://${ACCOUNT}.snowflakecomputing.com" ;; esac
ACCOUNT_URL="${ACCOUNT_URL%/}"
# Snowflake hostnames use hyphens; the audience must match the edge's SALESFORCE_JWT_AUDIENCE and the integration.
ACCOUNT_URL="$(printf '%s' "$ACCOUNT_URL" | tr '_' '-' | tr 'A-Z' 'a-z')"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cp "$ROOT/apps/salesforce/sfdx-project.json" "$ROOT/apps/salesforce/.forceignore" "$TMP/"
cp -R "$ROOT/apps/salesforce/force-app" "$TMP/force-app"
D="$TMP/force-app/main/default"

if [[ "$BUILD" == 1 && "$DRY" == 0 ]]; then
  step "Building the static resource"
  # The SPA picks /session/jwt or /session/service from the build-time mode, so it must match the edge.
  VITE_SALESFORCE_AUTH_MODE="$AUTH_MODE" node "$ROOT/apps/salesforce/scripts/build-static-resource.mjs"
  rm -rf "$D/staticresources"; cp -R "$ROOT/apps/salesforce/force-app/main/default/staticresources" "$D/staticresources"
fi

step "Rendering metadata from $ENV_FILE"
python3 - "$D" "$AUTH_MODE" "$EDGE_URL" "$ACCOUNT_URL" "$ISSUER" "$ROLE" "$AGENT" <<'PY'
import re, sys
from xml.sax.saxutils import escape
d, mode, edge, acct, issuer, role, agent = sys.argv[1:8]
p = f"{d}/customMetadata/Snowflake_Agents_Config.Default.md-meta.xml"
x = open(p).read()
def setv(field, value):
    global x
    pat = re.compile(r'(<field>%s</field><value xsi:type="xsd:string">)[^<]*(</value>)' % field)
    if pat.search(x):
        x = pat.sub(lambda m: m.group(1) + escape(value) + m.group(2), x)
    else:
        x = x.replace('</CustomMetadata>', f'    <values><field>{field}</field><value xsi:type="xsd:string">{escape(value)}</value></values>\n</CustomMetadata>')
setv('Auth_Mode__c', mode); setv('Edge_Url__c', edge); setv('Snowflake_Account_Url__c', acct)
if issuer: setv('Oauth_Issuer__c', issuer)
if role: setv('Oauth_Snowflake_Role__c', role)
if agent: setv('Default_Agent_Fqn__c', agent)
open(p, 'w').write(x)
c = f"{d}/cspTrustedSites/Snowflake_Agents_Edge.cspTrustedSite-meta.xml"
t = open(c).read().replace('https://your-edge.example.com', edge)
open(c, 'w').write(t)
PY
grep -q 'your-edge.example.com\|account.snowflakecomputing.com' "$D/customMetadata/"*.xml "$D/cspTrustedSites/"*.xml && die "placeholders remain after rendering"
info "edge=$EDGE_URL account=$ACCOUNT_URL mode=$AUTH_MODE"

if [[ "$DRY" == 1 ]] && ! command -v sf >/dev/null; then info "sf CLI not found: rendered only"; exit 0; fi
require_sf_binary
if [[ "$DRY" == 1 ]] && ! sf org display -o "$ALIAS" >/dev/null 2>&1; then
  warn "org $ALIAS is not logged in; rendered only"; exit 0
fi
require_sf_org

cd "$TMP"
TESTFLAGS=(--test-level NoTestRun); [[ "$TESTS" == 1 ]] && TESTFLAGS=(--test-level RunLocalTests)
if [[ "$DRY" == 1 ]]; then
  step "Validating against $ALIAS (no deploy)"
  sf project deploy validate -o "$ALIAS" -d force-app "${TESTFLAGS[@]}"
else
  step "Deploying to $ALIAS"
  sf project deploy start -o "$ALIAS" -d force-app "${TESTFLAGS[@]}"
  step "Assigning the permission set to the deploying user"
  # "Duplicate PermissionSetAssignment" on a re-deploy is harmless: the user already has it.
  sf org assign permset -o "$ALIAS" -n Snowflake_Agents_User || warn "permission set not assigned (harmless if it says Duplicate PermissionSetAssignment)"
fi
