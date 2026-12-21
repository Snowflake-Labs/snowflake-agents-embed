#!/usr/bin/env bash
# Remove the SAP install. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/sap/scripts/teardown.sh [plan|down] [--yes] [--verify] [--abap] [--keep-worker] [--keep-snowflake]
#        [--drop-ingress-policy] [-c <conn>]
#   plan      list what exists and the action that would remove it
#   down      remove it (needs --yes)
#   --verify  with plan: fail if anything still exists
#   --drop-ingress-policy  also drop AGENTS_SAP_INGRESS_POLICY (off by default), unsetting it first from AGENTS_SAP_* users only
# Removes, in this order:
#   1. the edge Worker (EDGE_WORKER_NAME, default agents-embed-sap)
#   2. Snowflake (snow -c, else SNOWFLAKE_CONNECTION from .env): service, compute pool, external access integration, the
#      SAP_EDGE_OAUTH integration, database AGENTS_SAP_APP_DB, user AGENTS_SAP_SVC, with --drop-ingress-policy the network
#      policy, and role AGENTS_SAP_USER. Before the role is dropped its grants outside AGENTS_SAP_APP_DB are saved to
#      apps/sap/.teardown/AGENTS_SAP_USER.sql (gitignored): replay them after a re-install with
#      bash scripts/role-grants.sh replay --host sap. The role is kept if the save fails.
#   3. only with --abap, on the SAP system (SAP_BASE_URL as SAP_DEPLOY_USER): the ICF node /sap/bc/zsfagents, the ZSFAGENTS
#      classes and tables (names in names.sh), the BSP ZSFAGENTS_UI and the users SFA_E2E_AGT, SFA_E2E_NOR, SFA_E2E_UNM.
#      Nothing else on the SAP system, whatever .env says. The ZSFAGENTS_LOG audit rows go with its table: export them
#      first if you need them. The roles ZSFAGENTS_USER and ZSFAGENTS_ADMIN are not deleted by the script (a PFCG role
#      belongs in a transport): down prints the PFCG step, re-checks read-only and fails while either role still exists.
# A failed step does not stop the rest; the script exits non-zero at the end. Left in place: the SAP system itself (the
# SAP shared PoC objects, SLT/ODP, other users), the package $ZSFAGENTS and the PSE ZSFAGT (remove in SE80 / STRUST).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/guard.sh
source "$ROOT/scripts/lib/guard.sh"
# shellcheck source=../../../scripts/lib/policy-detach.sh
source "$ROOT/scripts/lib/policy-detach.sh"
# shellcheck source=../../../scripts/lib/role-grants.sh
source "$ROOT/scripts/lib/role-grants.sh"
# shellcheck source=names.sh
source "$ROOT/apps/sap/scripts/names.sh"

CMD="plan"; YES=0; VERIFY=0; CONN=""
DO_ABAP=0; DO_WORKER=1; DO_SNOWFLAKE=1; DROP_POLICY=0
INGRESS_POLICY=AGENTS_SAP_INGRESS_POLICY
GRANTS_DIR="${GRANTS_DIR:-$ROOT/apps/sap/.teardown}"
ARGS=("$@")
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|down) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --verify) VERIFY=1; shift ;;
    --abap) DO_ABAP=1; shift ;;
    --keep-worker) DO_WORKER=0; shift ;;
    --keep-snowflake) DO_SNOWFLAKE=0; shift ;;
    --drop-ingress-policy) DROP_POLICY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"
[[ "$DROP_POLICY" == 0 || "$DO_SNOWFLAKE" == 1 ]] || die "--drop-ingress-policy needs the Snowflake step (drop --keep-snowflake)"

ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
[[ -f "$ENV_FILE" ]] || ENV_FILE=/dev/null

WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-$SAP_WORKER_DEFAULT}"
[[ "$WORKER" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || die "EDGE_WORKER_NAME \"${WORKER}\" is not a valid Worker name"

FAILED=0
LEFT=0

# obj LABEL EXISTS_CMD... -- ACTION_DESC ACTION_CMD...
# plan: report exists/missing. down: run the action and count a failure.
obj() {
  local label="$1"; shift
  local -a check=() act=()
  while [[ "$1" != -- ]]; do check+=("$1"); shift; done
  shift
  local desc="$1"; shift
  act=("$@")
  local state=missing
  if "${check[@]}"; then state=exists; LEFT=$((LEFT + 1)); fi
  if [[ "$CMD" == plan ]]; then
    printf '%-8s %s\n         -> %s\n' "$state" "$label" "$desc"
    return 0
  fi
  step "$label"
  if [[ "$state" == missing ]]; then info "already absent"; return 0; fi
  if "${act[@]}"; then return 0; fi
  warn "failed: $desc"
  FAILED=$((FAILED + 1))
}
unknown() { printf '%-8s %s\n         -> %s\n' unknown "$1" "$2"; [[ "$CMD" == plan ]] || { warn "skipped: $1 ($2)"; FAILED=$((FAILED + 1)); }; }

# 1: Worker
if (( DO_WORKER )); then
  worker_here() { (cd "$ROOT/packages/sap-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
  obj "worker ${WORKER}" worker_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/sap-edge" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$ROOT" "$WORKER"
fi

# 2: Snowflake
if (( DO_SNOWFLAKE )); then
  require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
  # sql_exists SHOW_SQL NAME — true when the SHOW output mentions NAME.
  sql_exists() { snow_sql --format json -q "$1" 2>/dev/null | grep -qi -- "\"$2\""; }
  drop_sql() { snow_sql -q "$1" >/dev/null; }
  svc="${SAP_SERVICE##*.}"
  obj "service ${SAP_SERVICE}" sql_exists "SHOW SERVICES LIKE '${svc}' IN SCHEMA ${SAP_DB}.PUBLIC" "$svc" -- \
    "DROP SERVICE IF EXISTS ${SAP_SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${SAP_SERVICE}"
  obj "compute pool ${SAP_POOL}" sql_exists "SHOW COMPUTE POOLS LIKE '${SAP_POOL}'" "$SAP_POOL" -- \
    "DROP COMPUTE POOL IF EXISTS ${SAP_POOL}" drop_sql "DROP COMPUTE POOL IF EXISTS ${SAP_POOL}"
  obj "integration ${SAP_EAI}" sql_exists "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE '${SAP_EAI}'" "$SAP_EAI" -- \
    "DROP INTEGRATION IF EXISTS ${SAP_EAI}" drop_sql "DROP INTEGRATION IF EXISTS ${SAP_EAI}"
  obj "integration ${SAP_OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${SAP_OAUTH_INT}'" "$SAP_OAUTH_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${SAP_OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${SAP_OAUTH_INT}"
  obj "database ${SAP_DB}" sql_exists "SHOW DATABASES LIKE '${SAP_DB}'" "$SAP_DB" -- \
    "DROP DATABASE IF EXISTS ${SAP_DB}" drop_sql "DROP DATABASE IF EXISTS ${SAP_DB}"
  obj "user ${SAP_SVC_USER}" sql_exists "SHOW USERS LIKE '${SAP_SVC_USER}'" "$SAP_SVC_USER" -- \
    "DROP USER IF EXISTS ${SAP_SVC_USER}" drop_sql "DROP USER IF EXISTS ${SAP_SVC_USER}"
  # detach_and_drop_policy unsets it from AGENTS_SAP_* users only and reports anyone else (scripts/lib/policy-detach.sh).
  if (( DROP_POLICY )); then
    obj "network policy ${INGRESS_POLICY}" sql_exists "SHOW NETWORK POLICIES LIKE '${INGRESS_POLICY}'" "$INGRESS_POLICY" -- \
      "unset it from AGENTS_SAP_* users that carry it, then DROP NETWORK POLICY ${INGRESS_POLICY}" \
      detach_and_drop_policy "$INGRESS_POLICY" AGENTS_SAP_
  fi
  GRANTS_FILE="$GRANTS_DIR/${SAP_USER_ROLE}.sql"
  # save_then_drop_role — back up the role's grants (outside the app database) first; keep the role if that fails.
  save_then_drop_role() {
    mkdir -p "$GRANTS_DIR" && chmod 700 "$GRANTS_DIR" \
      && save_role_grants "$SAP_USER_ROLE" "$GRANTS_FILE" "$SAP_DB" \
      || { warn "could not save the grants of ${SAP_USER_ROLE} to ${GRANTS_FILE}; the role is kept"; return 1; }
    info "saved its grants to ${GRANTS_FILE}; after a re-install: bash scripts/role-grants.sh replay --host sap"
    drop_sql "DROP ROLE IF EXISTS ${SAP_USER_ROLE}"
  }
  obj "role ${SAP_USER_ROLE}" sql_exists "SHOW ROLES LIKE '${SAP_USER_ROLE}'" "$SAP_USER_ROLE" -- \
    "save its grants to apps/sap/.teardown/${SAP_USER_ROLE}.sql, then DROP ROLE IF EXISTS ${SAP_USER_ROLE}" save_then_drop_role
fi

# 3: the SAP system (only with --abap). ADT for classes, tables and the BSP; classrun for the ICF node, roles and users.
if (( DO_ABAP )); then
  for k in SAP_BASE_URL SAP_CLIENT SAP_DEPLOY_USER SAP_DEPLOY_PASSWORD; do [[ -n "$(envval "$k")" ]] || die "--abap needs $k in $ENV_FILE"; done
  ADT_PY="$ROOT/apps/sap/scripts/lib/adt.py"
  # adtx exists|delete class|table|program|bsp NAME — a thin ADT client on top of adt.py (nothing is hard-coded but the four kinds).
  adtx() {
    python3 -I - "$ENV_FILE" "$1" "$2" "$3" "$ADT_PY" <<'PY'
import sys, importlib.util, urllib.parse
env_file, action, kind, name, adt_py = sys.argv[1:6]
spec = importlib.util.spec_from_file_location("adt", adt_py); adt = importlib.util.module_from_spec(spec); spec.loader.exec_module(adt)
a = adt.Adt(adt.load_env(env_file))
a.req("GET", "/sap/bc/adt/discovery", accept="application/atomsvc+xml")
low = name.lower()
if kind == "bsp":
    svc = "/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV"
    a.req("GET", svc + "/", accept="application/atomsvc+xml", extra={"X-CSRF-Token": "fetch"})
    q = urllib.parse.quote(name)
    s, _ = a.req("GET", f"{svc}/Repositories('{q}')", accept="application/atom+xml")
    if action == "exists":
        sys.exit(0 if s == 200 else 1)
    s, d = a.req("DELETE", f"{svc}/Repositories('{q}')?TransportRequest=&CondenseMessagesInHttpResponseHeader=X", accept="application/atom+xml")
    sys.exit(0 if s in (200, 202, 204) else 1)
base = {"class": f"/sap/bc/adt/oo/classes/{low}", "program": f"/sap/bc/adt/programs/programs/{low}"}.get(kind, f"/sap/bc/adt/ddic/tables/{low}")
s, _ = a.req("GET", base, accept="application/xml, */*")
if action == "exists":
    sys.exit(0 if s == 200 else 1)
lh = a.lock(base)
if not lh:
    sys.exit(1)
s, d = a.req("DELETE", f"{base}?lockHandle={lh}")
sys.exit(0 if s in (200, 204) else 1)
PY
  }
  # sapx NAME ABAP... — run a class in $TMP through adt.py (the source comes from the here-doc on stdin of the caller).
  sapx() {
    local src; src="$(mktemp -t sfa_teardown.XXXXXX.abap)"; cat > "$src"
    python3 -I "$ADT_PY" run "$ENV_FILE" ZCL_SFA_SETUP "$src" "$@" >"$src.out" 2>&1; local rc=$?
    grep -E '^(exists|missing|deleted|FAILED)' "$src.out" || true
    rm -f "$src" "$src.out"; return $rc
  }
  abap_probe() { # abap_probe KIND NAME — 0 when the thing exists
    sapx "KIND=$1" "NAME=$2" <<'ABAP'
CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION. INTERFACES if_oo_adt_classrun.
ENDCLASS.
CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    CASE '{{KIND}}'.
      WHEN 'user'.
        SELECT SINGLE bname FROM usr02 WHERE bname = '{{NAME}}' INTO @DATA(u).
        out->write( COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'missing' ) ).
      WHEN 'role'.
        SELECT SINGLE agr_name FROM agr_define WHERE agr_name = '{{NAME}}' INTO @DATA(r).
        out->write( COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'missing' ) ).
      WHEN 'icf'.
        SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = '{{NAME}}' INTO @DATA(n).
        out->write( COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'missing' ) ).
      WHEN 'tcode'.
        SELECT SINGLE tcode FROM tstc WHERE tcode = '{{NAME}}' INTO @DATA(tc).
        out->write( COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'missing' ) ).
    ENDCASE.
  ENDMETHOD.
ENDCLASS.
ABAP
  }
  abap_exists() { abap_probe "$1" "$2" | grep -q '^exists'; }
  abap_delete() { # abap_delete KIND NAME — only the names this script lists; the class refuses anything else
    sapx "KIND=$1" "NAME=$2" <<'ABAP'
CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION. INTERFACES if_oo_adt_classrun.
ENDCLASS.
CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    DATA return TYPE bapiret2_t.
    CASE '{{KIND}}'.
      WHEN 'user'.
        IF NOT '{{NAME}}' CP 'SFA_E2E_*' AND '{{NAME}}' <> 'SFA_GUI_SVC'.
          out->write( 'FAILED refusing a user outside SFA_E2E_* and SFA_GUI_SVC' ). RETURN.
        ENDIF.
        CALL FUNCTION 'BAPI_USER_DELETE' EXPORTING username = '{{NAME}}' TABLES return = return.
        COMMIT WORK.
      WHEN 'icf'.
        TRY.
            IF '{{NAME}}' <> 'ZSFAGENTS' AND '{{NAME}}' <> 'ZSFAGENTS_GUI'.
              out->write( 'FAILED refusing an ICF node outside ZSFAGENTS and ZSFAGENTS_GUI' ). RETURN.
            ENDIF.
            SELECT SINGLE icfparguid FROM icfservice WHERE icf_name = '{{NAME}}' INTO @DATA(parent).
            cl_icf_tree=>if_icf_tree~delete_node( EXPORTING icf_name = CONV #( '{{NAME}}' ) icfparguid = parent ).
            COMMIT WORK.
          CATCH cx_root INTO DATA(err).
            out->write( |FAILED { err->get_text( ) }; remove the node in SICF| ). RETURN.
        ENDTRY.
      WHEN 'tcode'.
        IF '{{NAME}}' <> 'ZSFAGENTS_GUI'.
          out->write( 'FAILED refusing a transaction other than ZSFAGENTS_GUI' ). RETURN.
        ENDIF.
        CALL FUNCTION 'RPY_TRANSACTION_DELETE' EXPORTING transaction = 'ZSFAGENTS_GUI' EXCEPTIONS OTHERS = 1.
        COMMIT WORK.
      WHEN OTHERS.
        out->write( 'FAILED unknown kind' ). RETURN.
    ENDCASE.
    out->write( 'deleted' ).
  ENDMETHOD.
ENDCLASS.
ABAP
    [[ "$(abap_probe "$1" "$2" | head -1)" == missing ]]
  }
  # pfcg_role_gone NAME — a PFCG role is removed in PFCG, in a transport, not by this script: print the step, then
  # re-check read-only (agr_define) and fail while the role exists, so down never reports success with it in place.
  pfcg_role_gone() {
    if [[ "$(abap_probe role "$1" | head -1)" == missing ]]; then info "role $1 is gone"; return 0; fi
    warn "role $1 still exists on the SAP system. Delete it yourself, then re-run down:"
    info "  1. log on to client $(envval SAP_CLIENT) and run transaction PFCG"
    info "  2. enter role $1, then Role > Delete (removing a role also removes its user assignments)"
    info "  3. record the deletion in a transport request you own (a local \$ZSFAGENTS install may need none), and release it"
    info "     with the rest of your change if the role was transported"
    return 1
  }
  obj "SAP ICF node ${SAP_ICF_NODE}" abap_exists icf ZSFAGENTS -- "delete the ICF node" abap_delete icf ZSFAGENTS
  obj "SAP ICF node ${SAP_ICF_NODE_GUI}" abap_exists icf ZSFAGENTS_GUI -- "delete the GUI ICF node" abap_delete icf ZSFAGENTS_GUI
  obj "SAP transaction ${SAP_GUI_TCODE}" abap_exists tcode "$SAP_GUI_TCODE" -- "delete the transaction" abap_delete tcode "$SAP_GUI_TCODE"
  obj "SAP report ${SAP_GUI_PROGRAM}" adtx exists program "$SAP_GUI_PROGRAM" -- "ADT delete report ${SAP_GUI_PROGRAM}" adtx delete program "$SAP_GUI_PROGRAM"
  obj "SAP user ${SAP_GUI_SERVICE_USER}" abap_exists user "$SAP_GUI_SERVICE_USER" -- "delete user ${SAP_GUI_SERVICE_USER}" abap_delete user "$SAP_GUI_SERVICE_USER"
  for c in zcl_sfagents_gui_http zcl_sfagents_gui_js zcl_sfagents_gui_events zcl_sfagents_launch zcl_sfagents_http zcl_sfagents_action zcl_sfagents_context zcl_sfagents_jwt zcl_sfagents_cfg zcx_sfagents; do
    n="$(printf '%s' "$c" | tr '[:lower:]' '[:upper:]')"
    [[ " $SAP_ABAP_CLASSES " == *" $n "* ]] || die "internal: $n is not in SAP_ABAP_CLASSES"
    obj "SAP class ${n}" adtx exists class "$n" -- "ADT delete class ${n}" adtx delete class "$n"
  done
  for t in $SAP_ABAP_TABLES; do obj "SAP table ${t}" adtx exists table "$t" -- "ADT delete table ${t}" adtx delete table "$t"; done
  obj "SAP BSP ${SAP_BSP}" adtx exists bsp "$SAP_BSP" -- "delete the UI5 repository ${SAP_BSP}" adtx delete bsp "$SAP_BSP"
  for u in $SAP_E2E_USERS; do obj "SAP user ${u}" abap_exists user "$u" -- "delete user ${u}" abap_delete user "$u"; done
  for r in $SAP_ABAP_ROLES; do
    obj "SAP role ${r}" abap_exists role "$r" -- "manual: delete role ${r} in PFCG (with its transport); down re-checks and fails while it exists" \
      pfcg_role_gone "$r"
  done
fi

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
step "Verify"
verify=()
for a in ${ARGS[@]+"${ARGS[@]}"}; do [[ "$a" == down || "$a" == --yes ]] || verify+=("$a"); done
bash "$0" plan --verify ${verify[@]+"${verify[@]}"}
if (( DROP_POLICY )); then
  info "Left in place: the SAP package, the PSE ZSFAGT (unless you removed it), and everything on the SAP system outside the ZSFAGENTS objects."
else
  info "Left in place: the SAP package, the PSE ZSFAGT (unless you removed it), the Snowflake ingress network policy ${INGRESS_POLICY} (--drop-ingress-policy drops it), and everything on the SAP system outside the ZSFAGENTS objects."
fi
