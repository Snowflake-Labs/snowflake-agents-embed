#!/usr/bin/env bash
# Per-mode Sigma e2e stacks. Default command is plan (prints SQL/commands, changes nothing).
#   bash apps/sigma/scripts/e2e-stack.sh <mode> [plan|up|down|status] [--yes] [--grant-tools] [-c <conn>]
#   --run ID   suffix every object with E2E_<ID> (1-8 lowercase alnum) and record a manifest for teardown.sh
#   --grant-tools (keypair-service): also grant the sample agent's tool objects to the user's default role
#
# Modes: snowflake-oauth | external-oauth | keypair-service | pat
# Live Snowflake/Cloudflare changes run only with `up --yes` or `down --yes`.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=lib/env.sh
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$ROOT/scripts/lib/env-write.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/e2e-names.sh"

MODE_ARG=""
CMD="plan"
YES=0
GRANT_TOOLS=0
CONN=""
RUN_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    snowflake-oauth|external-oauth|keypair-service|pat) MODE_ARG="$1"; shift ;;
    plan|up|down|status) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --grant-tools) GRANT_TOOLS=1; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE_ARG" ]] || die "usage: e2e-stack.sh <snowflake-oauth|external-oauth|keypair-service|pat> [plan|up|down|status] [--yes]"

BASE_ENV="${ENV_FILE:-$ROOT/apps/sigma/.env}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
[[ -z "$RUN_ID" ]] || { source "$ROOT/scripts/lib/guard.sh"; require_run_id "$RUN_ID"; }
derive_e2e_names
# keypair-service: when SNOWFLAKE_KEYPAIR_USER is this name, up creates it (and down drops it).
E2E_KP_POLICY=AGENTS_SIGMA_INGRESS_POLICY
E2E_KP_WAREHOUSE=XSMALL

edge_url_for_worker() {
  local base
  base="$(envval SIGMA_EDGE_URL 2>/dev/null || true)"
  if [[ "$base" =~ ^https://[a-zA-Z0-9-]+\.[a-zA-Z0-9.-]+\.workers\.dev/?$ ]]; then
    local rest="${base#https://}"
    rest="${rest#*.}"
    printf 'https://%s.%s' "$WORKER" "${rest%/}"
    return
  fi
  printf 'https://%s.<account>.workers.dev' "$WORKER"
}

overrides() {
  local edge redir origin
  edge="$(edge_url_for_worker)"
  redir="${edge%/}/oauth/callback"
  origin="$(envval ALLOWED_ORIGIN 2>/dev/null || true)"
  [[ -n "$origin" ]] || origin="https://app.sigmacomputing.com"
  cat <<EOF
SIGMA_AUTH_MODE=${MODE_ARG}
SERVICE=${SERVICE}
SECRET_SCHEMA=${SECRET_SCHEMA}
IMAGE_TAG=${IMAGE_TAG}
EDGE_WORKER_NAME=${WORKER}
SIGMA_EDGE_URL=${edge}
OAUTH_REDIRECT_URI=${redir}
ALLOWED_ORIGIN=${origin}
EOF
  if [[ "$MODE_ARG" == "pat" ]]; then
    echo "ALLOW_INSECURE_AUTH_MODE=1"
  fi
  if [[ "$MODE_ARG" == "keypair-service" ]]; then
    echo "SIGMA_ALLOW_KEYPAIR=1"
    local kp
    kp="$(envval SNOWFLAKE_KEYPAIR_USER 2>/dev/null || true)"
    if [[ -n "$RUN_ID" ]]; then echo "SNOWFLAKE_USER=${E2E_KP_USER}"
    elif [[ -n "$kp" ]]; then echo "SNOWFLAKE_USER=${kp}"; fi
  fi
}

write_env_overlay() {
  [[ -f "$BASE_ENV" ]] || die "missing $BASE_ENV"
  local ov
  ov="$(mktemp)"
  overrides > "$ov"
  python3 - "$BASE_ENV" "$OUT_ENV" "$ov" <<'PY'
import os, sys
src, dest, ovpath = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(src, encoding="utf-8").read()
overrides = {}
# Set by hand after building the workbook, not derived from the base file: keep across rewrites.
if os.path.isfile(dest):
    for line in open(dest, encoding="utf-8"):
        k, sep, v = line.strip().partition("=")
        if sep and k == "SIGMA_WORKBOOK_URL":
            overrides[k] = v
for line in open(ovpath, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    overrides[k] = v
out = []
seen = set()
for raw in text.splitlines():
    s = raw.strip()
    if s and not s.startswith("#") and "=" in s:
        k = s.split("=", 1)[0].strip()
        if k in overrides:
            out.append(f"{k}={overrides[k]}")
            seen.add(k)
            continue
    out.append(raw)
for k, v in overrides.items():
    if k not in seen:
        out.append(f"{k}={v}")
open(dest, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY
  rm -f "$ov"
  python3 - "$OUT_ENV" "$ROOT/apps/sigma/.env.test" <<'PY'
from pathlib import Path
import sys
dest, test = Path(sys.argv[1]), Path(sys.argv[2])
if not test.is_file():
    raise SystemExit(0)
pem_lines: list[str] = []
client_id = ""
in_pem = False
for raw in test.read_text().splitlines():
    s = raw.strip()
    if s.startswith("OAUTH_CLIENT_ID="):
        client_id = s.split("=", 1)[1].strip().strip("'").strip('"')
    if "BEGIN " in s and "PRIVATE" in s:
        in_pem = True
        pem_lines = [s.split("=", 1)[-1] if s.startswith("OAUTH_CLIENT_PRIVATE_KEY=") else s]
        continue
    if in_pem:
        pem_lines.append(s)
        if "END " in s:
            in_pem = False
text = dest.read_text()
if client_id and "OAUTH_CLIENT_ID=" not in {ln.split("=",1)[0] for ln in text.splitlines() if "=" in ln}:
    text = text.rstrip() + f"\nOAUTH_CLIENT_ID={client_id}\n"
elif client_id:
    lines = []
    for ln in text.splitlines():
        if ln.startswith("OAUTH_CLIENT_ID=") and ln.split("=",1)[1].strip() == "":
            lines.append(f"OAUTH_CLIENT_ID={client_id}")
        else:
            lines.append(ln)
    text = "\n".join(lines) + "\n"
if pem_lines and "END " in pem_lines[-1]:
    pem_path = dest.with_suffix(dest.suffix + ".oauth.pem")
    pem_path.write_text("\n".join(pem_lines) + "\n")
    pem_path.chmod(0o600)
    if "OAUTH_CLIENT_PRIVATE_KEY_FILE=" not in text:
        text = text.rstrip() + f"\nOAUTH_CLIENT_PRIVATE_KEY_FILE={pem_path}\n"
dest.write_text(text if text.endswith("\n") else text + "\n")
PY
  chmod 600 "$OUT_ENV"
}

secret_mount() {
  local name="$1" env="${2:-$1}"
  cat <<EOF
        - snowflakeSecret:
            objectName: AGENTS_SIGMA_APP_DB.${SECRET_SCHEMA}.${name}
          secretKeyRef: secret_string
          envVarName: ${env}
EOF
}

secret_mount_if() {
  local name="$1" env="${2:-$1}"
  local val
  val="$(envval "$env" 2>/dev/null || true)"
  [[ -n "$val" ]] || return 0
  secret_mount "$name" "$env"
}

extra_env_yaml() {
  case "$MODE_ARG" in
    pat) printf '        ALLOW_INSECURE_AUTH_MODE: "1"\n' ;;
    keypair-service)
      local user
      user="$(envval SNOWFLAKE_USER 2>/dev/null || true)"
      user="${user:-AGENTS_SIGMA_SVC}"
      printf '        SIGMA_ALLOW_KEYPAIR: "1"\n        SNOWFLAKE_USER: %s\n' "$user"
      ;;
    snowflake-oauth)
      local role
      role="$(envval OAUTH_ROLE 2>/dev/null || true)"
      if [[ -n "$role" ]]; then printf '        OAUTH_ROLE: "%s"\n' "$role"; fi
      ;;
    external-oauth)
      local scope
      scope="$(envval EXTERNAL_OAUTH_SCOPE 2>/dev/null || true)"
      if [[ -n "$scope" ]]; then printf '        EXTERNAL_OAUTH_SCOPE: "%s"\n' "$scope"; fi
      ;;
  esac
}

secrets_yaml() {
  secret_mount SIGMA_SHARED_SECRET
  secret_mount DEFAULT_AGENT_FQN
  secret_mount AGENT_ALLOW_LIST
  secret_mount ALLOWED_ORIGINS ALLOWED_ORIGIN
  secret_mount SNOWFLAKE_ACCOUNT_NAME SNOWFLAKE_ACCOUNT
  case "$MODE_ARG" in
    pat)
      secret_mount SNOWFLAKE_PAT
      ;;
    keypair-service)
      secret_mount SNOWFLAKE_PRIVATE_KEY
      ;;
    snowflake-oauth)
      secret_mount OAUTH_CLIENT_ID
      secret_mount OAUTH_CLIENT_PRIVATE_KEY
      secret_mount_if OAUTH_CLIENT_SECRET
      secret_mount OAUTH_REDIRECT_URI
      ;;
    external-oauth)
      secret_mount EXTERNAL_OAUTH_ISSUER
      secret_mount EXTERNAL_OAUTH_CLIENT_ID
      secret_mount EXTERNAL_OAUTH_AUDIENCE
      secret_mount EXTERNAL_OAUTH_CLIENT_SECRET
      secret_mount OAUTH_REDIRECT_URI
      ;;
  esac
}

render_spec() {
  local extra secrets
  extra="$(extra_env_yaml)"
  secrets="$(secrets_yaml)"
  IMAGE_TAG="$IMAGE_TAG" SIGMA_AUTH_MODE="$MODE_ARG" \
    EXTRA_ENV="$extra" SECRETS="$secrets" \
    python3 - "$ROOT/apps/sigma/scripts/e2e/service.spec.yml.tmpl" <<'PY'
from pathlib import Path
import os, sys
t = Path(sys.argv[1]).read_text()
for k in ("IMAGE_TAG", "SIGMA_AUTH_MODE", "EXTRA_ENV", "SECRETS"):
    t = t.replace("{{" + k + "}}", os.environ.get(k, ""))
print(t, end="")
PY
}

print_plan() {
  step "e2e stack plan for ${MODE_ARG}"
  info "env overlay: $OUT_ENV (gitignored; written on up)"
  info "overrides:"
  overrides | sed 's/^/    /'
  echo
  info "CREATE SERVICE ${SERVICE} IN COMPUTE POOL AGENTS_SIGMA_APP_POOL (SYSADMIN)"
  info "secrets schema ${SECRET_SCHEMA}; Worker ${WORKER}"
  echo
  echo "--- service spec ---"
  render_spec
  echo "---"
  case "$MODE_ARG" in
    snowflake-oauth)
      info "CREATE SECURITY INTEGRATION ${OAUTH_INT} TYPE=OAUTH OAUTH_CLIENT=CUSTOM"
      info "  OAUTH_REDIRECT_URI=<edge>/oauth/callback  NETWORK_POLICY=AGENTS_SIGMA_INGRESS_POLICY"
      info "  then SYSTEM\$SHOW_OAUTH_CLIENT_SECRETS and fill OAUTH_CLIENT_ID / SECRET"
      ;;
    external-oauth)
      info "CREATE SECURITY INTEGRATION ${EXT_INT} TYPE=EXTERNAL_OAUTH AZURE (upn -> login_name)"
      info "  Entra app redirect URI: <edge>/oauth/callback  (manual if Graph API is unavailable)"
      ;;
    keypair-service)
      info "If SNOWFLAKE_KEYPAIR_USER=${E2E_KP_USER}: CREATE ROLE/USER IF NOT EXISTS (TYPE=SERVICE, NETWORK_POLICY=${E2E_KP_POLICY}), implies --grant-tools"
      info "RSA key on <SNOWFLAKE_USER>: skip if the fingerprint matches, set an empty slot, else stop"
      info "GRANT USAGE ON AGENT <DEFAULT_AGENT_FQN> + SNOWFLAKE.CORTEX_USER TO <user's DEFAULT_ROLE>"
      if [[ "$GRANT_TOOLS" == 1 ]]; then
        info "--grant-tools: the sample agent's semantic view, search service, MCP server, functions, SKILLS stage and base tables"
      fi
      ;;
    pat)
      info "ALLOW_INSECURE_AUTH_MODE=1 on the service; PAT must stay role-restricted"
      ;;
  esac
  echo
  [[ -z "$AGENT_FQN" ]] || info "per-run agent ${AGENT_FQN} (copy of the Superstore agent; dropped at teardown)"
  info "Shared: IMAGE_REPO + AGENTS_SIGMA_APP_POOL + DEFAULT_AGENT_FQN (not dropped)"
  info "Test users (created on up): AGENTS_SIGMA_E2E_NOGRANT, AGENTS_SIGMA_E2E_BLOCKED"
  info "  with authentication policy ${E2E_AUTH_POLICY} (PASSWORD, OAUTH) and AGENTS_SIGMA_E2E_BLOCK_POLICY"
  info "  NOGRANT carries AGENTS_SIGMA_INGRESS_POLICY (the long-lived install's; checked, never created)"
  echo
  info "Sigma (manual, not auto-run):"
  info "  1. add the plugin in Sigma (Administration > Plugins) with Production URL <edge>/"
  info "  2. build the workbook per examples/superstore-360/sigma/README.md and set SIGMA_WORKBOOK_URL in ${OUT_ENV##*/}"
  info "  3. run save-session.sh to capture the Sigma session for the live e2e"
  echo
  info "up:    bash apps/sigma/scripts/e2e-stack.sh ${MODE_ARG} up --yes"
  info "down:  bash apps/sigma/scripts/e2e-stack.sh ${MODE_ARG} down --yes"
}

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"

require_yes() {
  [[ "$YES" == 1 ]] || die "$CMD is live; re-run with --yes after reviewing the plan"
}

write_sql_file() {
  local path="$1"
  cat > "$path"
}

# Set KEY in the overlay with env_set (mktemp + mv, 0600); the value never reaches argv.
set_overlay_key() {
  ENV_SET_VAL="$2" env_set "$OUT_ENV" "$1" || die "could not write $1 to ${OUT_ENV}"
}

up_stack() {
  require_yes
  [[ -f "$BASE_ENV" ]] || die "missing $BASE_ENV"
  ENV_FILE="$BASE_ENV"
  # Record intent first: teardown is IF EXISTS, so a run that dies half-way is still fully removable.
  manifest_add schema "AGENTS_SIGMA_APP_DB.${SECRET_SCHEMA}" snowflake
  manifest_add service "$SERVICE" snowflake
  manifest_add worker "$WORKER" cloudflare
  manifest_add overlay "$OUT_ENV" local
  [[ "$MODE_ARG" != snowflake-oauth ]] || manifest_add integration "$OAUTH_INT" snowflake
  [[ "$MODE_ARG" != external-oauth ]] || manifest_add integration "$EXT_INT" snowflake
  [[ "$MODE_ARG" != keypair-service ]] || { manifest_add user "$E2E_KP_USER" snowflake; manifest_add role "$E2E_KP_USER" snowflake; }
  write_env_overlay
  ENV_FILE="$OUT_ENV"
  chmod 600 "$OUT_ENV"
  if [[ -n "$AGENT_FQN" ]]; then
    step "per-run agent ${AGENT_FQN}"
    # External OAuth runs as the scope's session:role; without USAGE on the run's agent Cortex answers 399513.
    if [[ -z "${E2E_AGENT_ROLES:-}" && "$MODE_ARG" == external-oauth ]]; then
      E2E_AGENT_ROLES="$(envval EXTERNAL_OAUTH_SCOPE | sed -nE 's#.*/session:role:([A-Za-z0-9_]+).*#\1#p')"
      [[ -n "$E2E_AGENT_ROLES" ]] || warn "EXTERNAL_OAUTH_SCOPE has no session:role:<ROLE>; set E2E_AGENT_ROLES so the signed-in user can use ${AGENT_FQN}"
    fi
    bash "$ROOT/scripts/e2e/e2e-agent.sh" "$RUN_ID" up --host sigma --manifest "$MANIFEST_FILE" \
      ${E2E_AGENT_ROLES:+--roles "$E2E_AGENT_ROLES"} ${CONN:+-c "$CONN"}
    set_overlay_key DEFAULT_AGENT_FQN "$AGENT_FQN"
    set_overlay_key AGENT_ALLOW_LIST "[{\"fqn\":\"${AGENT_FQN}\",\"displayName\":\"E2E agent\"}]"
  fi
  step "Validating overlay"
  VALIDATE_FOR=e2e-stack ENV_FILE="$OUT_ENV" bash "$ROOT/apps/sigma/scripts/validate-env.sh"

  local sql
  sql="$(mktemp -t e2e-stack.XXXXXX.sql)"
  # Keep the path in a global so the EXIT trap can see it after `local` goes out of scope.
  E2E_STACK_SQL="$sql"
  trap 'rm -f "${E2E_STACK_SQL:-}"' EXIT

  step "Secrets in ${SECRET_SCHEMA}"
  ENV_FILE="$OUT_ENV" SECRET_SCHEMA="$SECRET_SCHEMA" bash "$ROOT/apps/sigma/scripts/fill-dev-secrets.sh" ${CONN:+-c "$CONN"}

  if [[ "$MODE_ARG" == "snowflake-oauth" ]]; then
    step "Snowflake OAuth integration ${OAUTH_INT} (ACCOUNTADMIN)"
    local redir pem pub
    redir="$(envval OAUTH_REDIRECT_URI)"
    pem="$(envval OAUTH_CLIENT_PRIVATE_KEY)"
    if [[ -z "$pem" ]]; then
      local pemfile
      pemfile="$(envval OAUTH_CLIENT_PRIVATE_KEY_FILE)"
      if [[ -z "$pemfile" || ! -f "$pemfile" ]]; then
        # No client key supplied: keep a per-stack one next to the overlay so re-runs reuse it.
        pemfile="${OUT_ENV}.oauth.pem"
        if [[ ! -f "$pemfile" ]]; then
          (umask 077; openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$pemfile" 2>/dev/null) \
            || die "openssl could not generate the OAuth client key"
          info "Generated OAuth client key ${pemfile#"$ROOT"/} (0600)"
        fi
        set_overlay_key OAUTH_CLIENT_PRIVATE_KEY_FILE "$pemfile"
      fi
      pem="$(cat "$pemfile")"
    fi
    pub=""
    if [[ -n "$pem" ]]; then
      pub="$(printf '%s\n' "$pem" | openssl pkey -pubout 2>/dev/null | grep -v '^-' | tr -d '\n' || true)"
    fi
    write_sql_file "$sql" <<EOF
USE ROLE ACCOUNTADMIN;
CREATE SECURITY INTEGRATION IF NOT EXISTS ${OAUTH_INT}
  TYPE = OAUTH ENABLED = TRUE
  OAUTH_CLIENT = CUSTOM
  OAUTH_CLIENT_TYPE = 'CONFIDENTIAL'
  OAUTH_REDIRECT_URI = '${redir}'
  OAUTH_ISSUE_REFRESH_TOKENS = TRUE
  OAUTH_ENFORCE_PKCE = TRUE
  OAUTH_ANY_ROLE_MODE = 'ENABLE'
  BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')
  NETWORK_POLICY = AGENTS_SIGMA_INGRESS_POLICY;
EOF
    snow_sql -f "$sql"
    # IF NOT EXISTS keeps a stale redirect URI; this stack owns the integration, so keep it on this edge.
    snow_sql -q "ALTER SECURITY INTEGRATION ${OAUTH_INT} SET OAUTH_REDIRECT_URI = '${redir}';"
    if [[ -n "$pub" ]]; then
      snow_sql -q "ALTER SECURITY INTEGRATION ${OAUTH_INT} SET OAUTH_CLIENT_RSA_PUBLIC_KEY = '${pub}';"
    fi
    # This stack's integration is the source of truth for its client; the base .env may carry another one.
    local creds
    creds="$(snow_sql --format json -q "SELECT SYSTEM\$SHOW_OAUTH_CLIENT_SECRETS('${OAUTH_INT}') AS c" \
      | python3 -c 'import json, sys; c = json.loads(json.load(sys.stdin)[0]["C"]); print(c["OAUTH_CLIENT_ID"]); print(c["OAUTH_CLIENT_SECRET"])')" \
      || die "could not read the client credentials of ${OAUTH_INT}"
    set_overlay_key OAUTH_CLIENT_ID "$(sed -n 1p <<<"$creds")"
    set_overlay_key OAUTH_CLIENT_SECRET "$(sed -n 2p <<<"$creds")"
    unset creds
    info "OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET written to the overlay (values not printed)"
    step "Secrets in ${SECRET_SCHEMA} (OAuth client)"
    ENV_FILE="$OUT_ENV" SECRET_SCHEMA="$SECRET_SCHEMA" bash "$ROOT/apps/sigma/scripts/fill-dev-secrets.sh" ${CONN:+-c "$CONN"}
  fi

  if [[ "$MODE_ARG" == "external-oauth" ]]; then
    step "External OAuth integration ${EXT_INT}"
    local issuer aud aud_list tenant
    issuer="$(envval EXTERNAL_OAUTH_ISSUER)"
    issuer="${issuer%/}"
    aud="$(envval EXTERNAL_OAUTH_AUDIENCE)"
    # v2 tokens carry the bare app id as aud, so the list holds both the id URI and the GUID.
    aud_list="$(printf '%s' "$aud" | tr ', ' '\n\n' | sed '/^$/d' | sed "s/.*/'&'/" | paste -sd, -)"
    tenant="${issuer#https://login.microsoftonline.com/}"
    tenant="${tenant%/v2.0}"
    # Entra issues v2 access tokens for the resource app, so iss is the v2 issuer, not sts.windows.net.
    # Snowflake allows one integration per issuer: reuse one that already claims it (e.g. the Teams one).
    local owner="" int_name
    for int_name in $(snow_sql --format json -q "SHOW SECURITY INTEGRATIONS" | python3 -c '
import json, sys
for r in json.load(sys.stdin):
    if str(r.get("type", "")).startswith("EXTERNAL_OAUTH"):
        print(r["name"])'); do
      [[ "$int_name" =~ ^[A-Za-z0-9_$]+$ ]] || continue
      owner="$(snow_sql --format json -q "DESC SECURITY INTEGRATION \"${int_name}\"" | ISS="$issuer" NAME="$int_name" python3 -c '
import json, os, sys
props = {p["property"]: p["property_value"] for p in json.loads(sys.stdin.read() or "[]")}
if props.get("EXTERNAL_OAUTH_ISSUER", "").rstrip("/") == os.environ["ISS"]:
    print(os.environ["NAME"] + " " + props.get("EXTERNAL_OAUTH_ANY_ROLE_MODE", "") + " " + props.get("EXTERNAL_OAUTH_AUDIENCE_LIST", ""))')" || owner=""
      [[ -z "$owner" ]] || break
    done
    if [[ -n "$owner" ]]; then
      read -r owner_name owner_any owner_aud <<<"$owner"
      info "Issuer already claimed by ${owner_name}; reusing it (ANY_ROLE_MODE=${owner_any})"
      [[ ",${owner_aud}," == *",${aud%%,*},"* ]] || die "${owner_name} audience list lacks ${aud%%,*}"
      if [[ "$owner_any" != "ENABLE" && "$(envval EXTERNAL_OAUTH_SCOPE)" != *"session:role:"* ]]; then
        die "${owner_name} has ANY_ROLE_MODE=${owner_any}; set EXTERNAL_OAUTH_SCOPE to <audience>/session:role:<ROLE> offline_access"
      fi
    else
      write_sql_file "$sql" <<EOF
USE ROLE ACCOUNTADMIN;
CREATE SECURITY INTEGRATION IF NOT EXISTS ${EXT_INT}
  TYPE = EXTERNAL_OAUTH ENABLED = TRUE EXTERNAL_OAUTH_TYPE = AZURE
  EXTERNAL_OAUTH_ISSUER = '${issuer}'
  EXTERNAL_OAUTH_JWS_KEYS_URL = 'https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys'
  EXTERNAL_OAUTH_AUDIENCE_LIST = (${aud_list})
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = ('upn')
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'login_name'
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'ENABLE';
EOF
      snow_sql -f "$sql"
    fi
    if command -v az >/dev/null 2>&1; then
      local cid redir tid uris
      cid="$(envval EXTERNAL_OAUTH_CLIENT_ID)"
      redir="$(envval OAUTH_REDIRECT_URI)"
      tid="$(envval EXTERNAL_OAUTH_ISSUER 2>/dev/null | sed -nE 's#.*/([0-9a-f-]{36})/.*#\1#p')"
      if [[ -n "$tid" && "$(az account show --query tenantId -o tsv 2>/dev/null)" != "$tid" ]]; then
        warn "az is not signed in to issuer tenant ${tid}; cannot check the Entra redirect URI ${redir} (az login --tenant ${tid} --allow-no-subscriptions)"
      elif uris="$(az ad app show --id "$cid" --query '[web.redirectUris, spa.redirectUris][]' -o tsv 2>/dev/null)"; then
        grep -qxF "$redir" <<<"$uris" && info "Entra redirect URI present on EXTERNAL_OAUTH_CLIENT_ID" \
          || die "Entra app EXTERNAL_OAUTH_CLIENT_ID lacks redirect URI ${redir} (AADSTS50011 at sign-in); add it alongside the existing URIs (az ad app update --web-redirect-uris replaces the list)"
      else
        warn "cannot read Entra app EXTERNAL_OAUTH_CLIENT_ID; add redirect URI ${redir} if it is missing"
      fi
    else
      info "Add Entra redirect URI $(envval OAUTH_REDIRECT_URI) on EXTERNAL_OAUTH_CLIENT_ID (az not installed)"
    fi
  fi

  if [[ "$MODE_ARG" == "keypair-service" ]]; then
    local user pem pub
    user="$(envval SNOWFLAKE_USER)"
    pem="$(envval SNOWFLAKE_PRIVATE_KEY)"
    [[ -n "$pem" ]] || { local f; f="$(envval SNOWFLAKE_PRIVATE_KEY_FILE)"; [[ -n "$f" ]] && pem="$(cat "$f")"; }
    pub="$(printf '%s\n' "$pem" | openssl pkey -pubout 2>/dev/null | grep -v '^-' | tr -d '\n' || true)"
    [[ -n "$user" && -n "$pub" ]] || die "keypair-service needs SNOWFLAKE_USER and a private key to set RSA_PUBLIC_KEY"
    [[ "$user" =~ ^[A-Za-z0-9_]+$ ]] || die "SNOWFLAKE_USER must be a plain identifier"
    if [[ "$user" == "$E2E_KP_USER" ]]; then
      # Dedicated e2e principal: SPCS NAT egress must pass its policy, unlike a user scoped to Sigma Cloud IPs.
      step "Dedicated keypair principal ${E2E_KP_USER}"
      write_sql_file "$sql" <<EOF
USE ROLE ACCOUNTADMIN;
CREATE ROLE IF NOT EXISTS ${E2E_KP_USER};
CREATE USER IF NOT EXISTS ${E2E_KP_USER}
  TYPE = SERVICE
  DEFAULT_ROLE = ${E2E_KP_USER}
  DEFAULT_WAREHOUSE = ${E2E_KP_WAREHOUSE}
  NETWORK_POLICY = ${E2E_KP_POLICY}
  COMMENT = 'e2e: keypair-service principal for the Sigma e2e stack';
GRANT ROLE ${E2E_KP_USER} TO USER ${E2E_KP_USER};
EOF
      snow_sql -f "$sql"
      local np
      np="$(snow_sql --format json -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${E2E_KP_USER}" \
        | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r[0]["value"] if r and r[0].get("level")=="USER" else "")')"
      [[ -n "$np" ]] || die "${E2E_KP_USER} has no user-level network policy; set ${E2E_KP_POLICY} before keypair-service"
      # Cloudflare ranges alone pass ingress but 390422 the container's Cortex hop from the pool NAT (SG8).
      local ips
      ips="$(snow_sql --format json -q "DESCRIBE NETWORK POLICY ${np}" | python3 -c '
import json, sys
print(next((r["value"] for r in json.load(sys.stdin) if r.get("name") == "ALLOWED_IP_LIST"), ""))')"
      grep -Eq "/(2[4-9]|3[0-2])(,|$)" <<<"$ips" \
        || warn "${np} lists no SPCS NAT /24; Cortex calls may hit network_policy_blocked. After a blocked turn run set-svc-network-policy.sh --user ${E2E_KP_USER}, check the candidate /24, then add --nat-cidr <cidr> --apply"
      GRANT_TOOLS=1
    fi
    step "RSA public key on ${user}"
    # Never replace a key the user already has: skip on a fingerprint match, set an empty slot, else die.
    local fp props
    fp="SHA256:$(printf '%s\n' "$pem" | openssl pkey -pubout -outform DER 2>/dev/null | openssl dgst -sha256 -binary | openssl enc -base64)"
    unset pem
    props="$(snow_sql --format json -q "DESC USER ${user}" | python3 -c '
import json, sys
p = {r["property"]: r["value"] for r in json.load(sys.stdin)}
v = lambda k: "" if p.get(k) in (None, "null") else p[k]
print(v("RSA_PUBLIC_KEY_FP"), v("RSA_PUBLIC_KEY_2_FP"), v("DEFAULT_ROLE"), sep="|")')"
    local fp1 fp2 role
    # "|", not a tab: whitespace IFS would collapse an empty RSA_PUBLIC_KEY_2_FP.
    IFS='|' read -r fp1 fp2 role <<<"$props"
    if [[ "$fp" == "$fp1" || "$fp" == "$fp2" ]]; then
      info "key already registered on ${user}"
    elif [[ -z "$fp1" ]]; then
      snow_sql -q "ALTER USER ${user} SET RSA_PUBLIC_KEY='${pub}';"
    elif [[ -z "$fp2" ]]; then
      snow_sql -q "ALTER USER ${user} SET RSA_PUBLIC_KEY_2='${pub}';"
    else
      die "${user} already has two different RSA keys; set RSA_PUBLIC_KEY_2 by hand or use the matching key file"
    fi
    # Additive only: the service runs as the user's default role, which needs the agent and Cortex.
    [[ "$role" =~ ^[A-Za-z0-9_]+$ ]] || die "${user} has no DEFAULT_ROLE; set one before keypair-service"
    local agent
    agent="$(envval DEFAULT_AGENT_FQN)"
    [[ "$agent" =~ ^[A-Za-z0-9_]+\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$ ]] || die "DEFAULT_AGENT_FQN must be DB.SCHEMA.AGENT"
    step "Grants to ${role} (additive)"
    write_sql_file "$sql" <<EOF
USE ROLE ACCOUNTADMIN;
GRANT USAGE ON AGENT ${agent} TO ROLE ${role};
GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE ${role};
EOF
    if [[ "$GRANT_TOOLS" == 1 ]]; then
      # Agent tools run as the caller, so the role needs each tool object. This list is the sample
      # Superstore agent's; other agents need their own.
      [[ "$agent" == SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT || "$agent" == "${AGENT_FQN:-__none__}" ]] \
        || die "--grant-tools knows only the sample agent SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT or the run's copy of it"
      local t s="SUPERSTORE.AGENTS"
      {
        echo "GRANT USAGE ON WAREHOUSE ${E2E_KP_WAREHOUSE} TO ROLE ${role};"
        echo "GRANT USAGE ON DATABASE SUPERSTORE TO ROLE ${role};"
        echo "GRANT USAGE ON SCHEMA ${s} TO ROLE ${role};"
        echo "GRANT SELECT ON SEMANTIC VIEW ${s}.SUPERSTORE_360 TO ROLE ${role};"
        echo "GRANT USAGE ON CORTEX SEARCH SERVICE ${s}.PRODUCT_REVIEWS_SEARCH TO ROLE ${role};"
        echo "GRANT USAGE ON MCP SERVER ${s}.SUPERSTORE_DEMO_MCP TO ROLE ${role};"
        echo "GRANT USAGE ON FUNCTION ${s}.CUSTOMER_HEALTH_SCORE(VARCHAR) TO ROLE ${role};"
        echo "GRANT USAGE ON FUNCTION ${s}.FORECAST_SALES(VARCHAR, NUMBER) TO ROLE ${role};"
        echo "GRANT USAGE ON FUNCTION ${s}.SUMMARISE_PRODUCT_REVIEWS(VARCHAR) TO ROLE ${role};"
        echo "GRANT READ ON STAGE ${s}.SKILLS TO ROLE ${role};"
        for t in CUSTOMERS DELIVERY_MODES ORDER_LINES PRODUCTS REGIONS SALES_COMMISSION SALES_TARGET; do
          echo "GRANT SELECT ON TABLE ${s}.${t} TO ROLE ${role};"
        done
      } >> "$sql"
    fi
    snow_sql -f "$sql"
  fi

  step "Test principals"
  write_sql_file "$sql" <<EOF
USE ROLE ACCOUNTADMIN;
CREATE ROLE IF NOT EXISTS AGENTS_SIGMA_E2E_NOGRANT;
CREATE USER IF NOT EXISTS AGENTS_SIGMA_E2E_NOGRANT
  DEFAULT_ROLE = AGENTS_SIGMA_E2E_NOGRANT
  COMMENT = 'e2e: Snowflake login without USAGE on the Sigma agent';
GRANT ROLE AGENTS_SIGMA_E2E_NOGRANT TO USER AGENTS_SIGMA_E2E_NOGRANT;
CREATE NETWORK POLICY IF NOT EXISTS AGENTS_SIGMA_E2E_BLOCK_POLICY
  ALLOWED_IP_LIST = ('127.0.0.1/32')
  COMMENT = 'e2e: blocks SPCS egress so Cortex returns network_policy_blocked';
CREATE ROLE IF NOT EXISTS AGENTS_SIGMA_E2E_BLOCKED;
CREATE USER IF NOT EXISTS AGENTS_SIGMA_E2E_BLOCKED
  DEFAULT_ROLE = AGENTS_SIGMA_E2E_BLOCKED
  COMMENT = 'e2e: login allowed, Cortex blocked by user network policy';
GRANT ROLE AGENTS_SIGMA_E2E_BLOCKED TO USER AGENTS_SIGMA_E2E_BLOCKED;
ALTER USER AGENTS_SIGMA_E2E_BLOCKED SET NETWORK_POLICY = AGENTS_SIGMA_E2E_BLOCK_POLICY;
CREATE AUTHENTICATION POLICY IF NOT EXISTS ${E2E_AUTH_POLICY}
  AUTHENTICATION_METHODS = ('PASSWORD', 'OAUTH')
  MFA_ENROLLMENT = 'REQUIRED_PASSWORD_ONLY'
  COMMENT = 'e2e test users: password sign-in in the OAuth popup, IP-restricted by network policy';
EOF
  snow_sql -f "$sql"
  # A user can carry one authentication policy; one that already has another keeps it.
  local u
  for u in AGENTS_SIGMA_E2E_NOGRANT AGENTS_SIGMA_E2E_BLOCKED; do
    snow_sql -q "ALTER USER ${u} SET AUTHENTICATION POLICY ${E2E_AUTH_POLICY}" >/dev/null 2>&1 \
      || info "${u} keeps its existing authentication policy (or the ALTER failed); password sign-in needs PASSWORD allowed"
  done

  # Passwords come from E2E_NOGRANT_PASSWORD / E2E_BLOCKED_PASSWORD; they go into the 0600 temp SQL
  # file, never argv or stdout. E2E_RUNNER_IP lets BLOCKED sign in from the runner while SPCS egress
  # (the Cortex call) stays blocked.
  local ngpw blpw runner
  ngpw="$(envval E2E_NOGRANT_PASSWORD 2>/dev/null || true)"
  blpw="$(envval E2E_BLOCKED_PASSWORD 2>/dev/null || true)"
  runner="$(envval E2E_RUNNER_IP 2>/dev/null || true)"
  [[ -z "$runner" || "$runner" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?$ ]] || die "E2E_RUNNER_IP must be an IPv4 address or CIDR"
  # Snowflake rejects re-setting the same password (PRIOR_USE), so only set it when the user has none.
  local haspw
  haspw="$(snow_sql --format json -q "SHOW USERS LIKE 'AGENTS_SIGMA_E2E_%'" | python3 -c '
import json, sys
print(" ".join(r["name"] for r in json.load(sys.stdin) if str(r.get("has_password")).lower() == "true"))')"
  [[ " $haspw " == *" AGENTS_SIGMA_E2E_NOGRANT "* ]] && ngpw=""
  [[ " $haspw " == *" AGENTS_SIGMA_E2E_BLOCKED "* ]] && blpw=""
  if [[ -n "$ngpw" || -n "$blpw" || -n "$runner" ]]; then
    # NOGRANT reuses the long-lived ingress policy (set-svc-network-policy.sh); check it exists before using it.
    snow_sql --format json -q "SHOW NETWORK POLICIES LIKE 'AGENTS_SIGMA_INGRESS_POLICY'" | grep -q '"AGENTS_SIGMA_INGRESS_POLICY"' \
      || die "AGENTS_SIGMA_INGRESS_POLICY does not exist: run set-svc-network-policy.sh --apply on the long-lived install first"
    ( umask 077
      {
        echo "USE ROLE ACCOUNTADMIN;"
        echo "ALTER USER AGENTS_SIGMA_E2E_NOGRANT SET NETWORK_POLICY = AGENTS_SIGMA_INGRESS_POLICY;"
        [[ -n "$ngpw" ]] && echo "ALTER USER AGENTS_SIGMA_E2E_NOGRANT SET PASSWORD = '${ngpw//\'/\'\'}' MUST_CHANGE_PASSWORD = FALSE;"
        [[ -n "$blpw" ]] && echo "ALTER USER AGENTS_SIGMA_E2E_BLOCKED SET PASSWORD = '${blpw//\'/\'\'}' MUST_CHANGE_PASSWORD = FALSE;"
        [[ -n "$runner" ]] && echo "ALTER NETWORK POLICY AGENTS_SIGMA_E2E_BLOCK_POLICY SET ALLOWED_IP_LIST = ('${runner}');"
        # The account enforces MFA for password sign-in; headless e2e logins rely on a 24h bypass.
        for u in AGENTS_SIGMA_E2E_NOGRANT AGENTS_SIGMA_E2E_BLOCKED; do
          [[ "$u" =~ ^[A-Za-z0-9_]+$ ]] && echo "ALTER USER ${u} SET MINS_TO_BYPASS_MFA = 1440;"
        done
        true
      } > "$sql" )
    snow_sql -f "$sql" >/dev/null
    : > "$sql"
    info "Test principal passwords / block policy set from env (values not printed)"
  else
    info "Set E2E_NOGRANT_PASSWORD / E2E_BLOCKED_PASSWORD (and E2E_RUNNER_IP) in the env so up sets them"
  fi

  # CREATE SERVICE needs :latest in the repo; a fresh base (bootstrap-dev-spcs.sql) has none yet.
  step "Image in IMAGE_REPO"
  if snow_sql --format json -q "SHOW IMAGES IN IMAGE REPOSITORY AGENTS_SIGMA_APP_DB.PUBLIC.IMAGE_REPO" \
      | python3 -c 'import json, sys; rows = json.load(sys.stdin); sys.exit(0 if any(r.get("image_name") == "agents-sigma-app" for r in rows) else 1)'; then
    info "agents-sigma-app present"
  else
    ENV_FILE="$OUT_ENV" bash "$ROOT/apps/sigma/scripts/push-dev-image.sh" ${CONN:+-c "$CONN"}
  fi

  step "CREATE SERVICE if missing (SYSADMIN)"
  local spec
  spec="$(render_spec)"
  write_sql_file "$sql" <<EOF
USE ROLE SYSADMIN;
CREATE SERVICE IF NOT EXISTS ${SERVICE}
  IN COMPUTE POOL AGENTS_SIGMA_APP_POOL
  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_SIGMA_EAI)
  MIN_INSTANCES = 1 MAX_INSTANCES = 1
  FROM SPECIFICATION \$\$
${spec}
\$\$;
GRANT SERVICE ROLE ${SERVICE}!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SIGMA_USER;
GRANT SERVICE ROLE ${SERVICE}!ALL_ENDPOINTS_USAGE TO USER AGENTS_SIGMA_SVC;
SHOW ENDPOINTS IN SERVICE ${SERVICE};
EOF
  snow_sql -f "$sql"

  # deploy-spcs.sh re-applies the live spec with only the digest swapped, so overlay env changes
  # (for example SNOWFLAKE_USER) would never reach an existing service. Re-apply the rendered spec on drift.
  step "Service env drift check"
  local drift
  drift="$(snow_sql --format json -q "DESCRIBE SERVICE ${SERVICE}" | RENDERED="$spec" python3 -c '
import json, os, re, sys
def env(s):
    return {m.group(1): m.group(2).strip().strip("\"'\''") for m in re.finditer(r"^\s+([A-Z][A-Z0-9_]*):[ \t]*(.*)$", s, re.M)}
live, want = env(json.load(sys.stdin)[0]["spec"]), env(os.environ["RENDERED"])
print(" ".join(sorted(k for k in set(live) | set(want) if live.get(k) != want.get(k))))')"
  if [[ -n "$drift" ]]; then
    info "env differs (${drift}); re-applying the rendered spec"
    write_sql_file "$sql" <<EOF
USE ROLE SYSADMIN;
ALTER SERVICE ${SERVICE} FROM SPECIFICATION \$\$
${spec}
\$\$;
EOF
    snow_sql -f "$sql"
  else
    info "service env matches the overlay"
  fi

  step "Pin SPCS_BASE from SHOW ENDPOINTS"
  local ingress
  ingress="$(
    snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE ${SERVICE}" \
      | python3 -c '
import json, sys
rows = json.load(sys.stdin)
if isinstance(rows, dict):
    rows = [rows]
url = ""
for r in rows:
    for k in ("ingress_url", "INGRESS_URL"):
        v = (r.get(k) or "").strip()
        if v:
            url = v if v.startswith("https://") else "https://" + v
            break
    if url:
        break
if not url:
    sys.exit("no ingress_url in SHOW ENDPOINTS")
print(url)
'
  )"
  set_overlay_key SPCS_BASE "$ingress"
  info "SPCS_BASE updated in overlay (value not printed)"

  step "Roll image digest onto ${SERVICE}"
  # Rebuild once per machine image; --no-build is insufficient when the tree has changed.
  ENV_FILE="$OUT_ENV" SERVICE="$SERVICE" SECRET_SCHEMA="$SECRET_SCHEMA" IMAGE_TAG="$IMAGE_TAG" \
    SKIP_SMOKE=1 bash "$ROOT/apps/sigma/scripts/deploy-spcs.sh" --skip-validate ${CONN:+-c "$CONN"}

  step "Edge Worker ${WORKER}"
  ENV_FILE="$OUT_ENV" bash "$ROOT/apps/sigma/scripts/set-edge-secrets.sh" --create
  ENV_FILE="$OUT_ENV" bash "$ROOT/apps/sigma/scripts/deploy-edge.sh" --create

  step "Smoke"
  ENV_FILE="$OUT_ENV" SERVICE="$SERVICE" bash "$ROOT/apps/sigma/scripts/smoke-test.sh"
  info "Set SIGMA_WORKBOOK_URL in $OUT_ENV once the Superstore workbook is built (see examples/superstore-360/sigma/README.md)"
}

down_stack() {
  require_yes
  local args=("$MODE_ARG" down --yes)
  [[ -z "$RUN_ID" ]] || args+=(--run "$RUN_ID")
  [[ -z "$CONN" ]] || args+=(-c "$CONN")
  bash "$ROOT/apps/sigma/scripts/teardown.sh" "${args[@]}"
}

status_stack() {
  ENV_FILE="${OUT_ENV}"
  if [[ -f "$OUT_ENV" ]]; then
    info "overlay $OUT_ENV"
  else
    info "no overlay yet ($OUT_ENV)"
    ENV_FILE="$BASE_ENV"
  fi
  snow_sql --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('${SERVICE}')" 2>/dev/null || info "service status unavailable"
  (cd "$ROOT/packages/sigma-edge" && npx wrangler deployments list --name "$WORKER") || info "worker ${WORKER} not found"
}

# Load base env when present so plan can fill hosts.
if [[ -f "$BASE_ENV" ]]; then
  ENV_FILE="$BASE_ENV"
else
  ENV_FILE="/dev/null"
fi

case "$CMD" in
  plan) print_plan ;;
  up) up_stack ;;
  down) down_stack ;;
  status) status_stack ;;
  *) die "unknown command $CMD" ;;
esac
