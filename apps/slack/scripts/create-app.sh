#!/usr/bin/env bash
# Create (or with --update, update) the Slack app from apps/slack/slack-manifest.template.json.
# The manifest is rendered with EDGE_PUBLIC_URL and EDGE_HOST into a temp file removed on exit, then sent to
# apps.manifest.create with SLACK_CONFIG_TOKEN (apps.manifest.update with SLACK_APP_ID for --update).
# --icon only uploads apps/slack/icon.png as the app icon (apps.icon.set; a manifest cannot carry one).
# canvases:write is added only when the write-back ceiling (SLACK_ALLOW_WRITEBACK, SLACK_WRITEBACK_KINDS)
# allows createCanvas. --dry-run prints the rendered manifest and calls nothing. Never echoes tokens or returned credentials.
# Config tokens expire after 12 hours: with SLACK_CONFIG_REFRESH_TOKEN set, each live run first rotates them with
# tooling.tokens.rotate and saves the new SLACK_CONFIG_TOKEN and SLACK_CONFIG_REFRESH_TOKEN to .env (env_set).
#   bash apps/slack/scripts/create-app.sh [--update|--icon] [--dry-run]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
TEMPLATE="$ROOT/apps/slack/slack-manifest.template.json"
ICON="$ROOT/apps/slack/icon.png"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
UPDATE=0; DRY=0; ICON_ONLY=0
for a in "$@"; do
  case "$a" in
    --update) UPDATE=1 ;;
    --icon) ICON_ONLY=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"
[[ -f "$TEMPLATE" ]] || die "missing $TEMPLATE"
(( UPDATE && ICON_ONLY )) && die "--icon and --update are separate runs"
command -v python3 >/dev/null || die "python3 not found on PATH"

EDGE="$(envval EDGE_PUBLIC_URL)"; EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[^/]+$ ]] || die "EDGE_PUBLIC_URL must be a bare https origin (got '${EDGE}')"
EDGE_HOST="${EDGE#https://}"
reject_pages_dev_host "$EDGE_HOST"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/slack-app.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
MANIFEST="$WORK/manifest.json"
ALLOW_WB="$(envval SLACK_ALLOW_WRITEBACK)"; WB_KINDS="$(envval SLACK_WRITEBACK_KINDS)"
EDGE_PUBLIC_URL="$EDGE" EDGE_HOST="$EDGE_HOST" ALLOW_WB="$ALLOW_WB" WB_KINDS="$WB_KINDS" \
  python3 - "$TEMPLATE" >"$MANIFEST" <<'PY'
import json, os, sys
txt = open(sys.argv[1]).read()
for k in ("EDGE_PUBLIC_URL", "EDGE_HOST"):
    txt = txt.replace("${" + k + "}", os.environ[k])
if "${" in txt:
    sys.exit("unrendered placeholder left in the manifest")
m = json.loads(txt)
# Mirrors parseWritebackCeilingEnv: unset kinds means every kind.
kinds = [k.strip() for k in os.environ["WB_KINDS"].split(",") if k.strip()]
if os.environ["ALLOW_WB"] in ("true", "1") and (not kinds or "createCanvas" in kinds):
    bot = m["oauth_config"]["scopes"]["bot"]
    if "canvases:write" not in bot:
        bot.append("canvases:write")
        bot.sort()
json.dump(m, sys.stdout, separators=(",", ":"))
PY

if (( DRY )); then
  if (( ICON_ONLY )); then
    [[ -f "$ICON" ]] || die "missing $ICON"
    step "Would upload $ICON with apps.icon.set (dry run; nothing sent)"
    exit 0
  fi
  step "Rendered manifest (dry run; nothing sent)"
  python3 -m json.tool "$MANIFEST"
  exit 0
fi

command -v curl >/dev/null || die "curl not found on PATH"

# Rotate first when a refresh token is set. The refresh token is single-use, so the new one is saved before the access
# token. Both go through files in $WORK (0700) and env_set, never argv or stdout.
if [[ -n "$(envval SLACK_CONFIG_REFRESH_TOKEN)" ]]; then
  step "Rotating the app configuration token (tooling.tokens.rotate)"
  ( umask 077; envval SLACK_CONFIG_REFRESH_TOKEN > "$WORK/refresh.in" )
  if curl -sS -m 30 --data-urlencode "refresh_token@$WORK/refresh.in" \
       "https://slack.com/api/tooling.tokens.rotate" > "$WORK/rotate.json" \
     && python3 - "$WORK" <<'PY'
import json, os, sys
d = sys.argv[1]
r = json.load(open(os.path.join(d, "rotate.json")))
if not r.get("ok") or not r.get("token") or not r.get("refresh_token"):
    sys.exit(f"  error: {r.get('error', 'no token in the response')}")
open(os.path.join(d, "refresh.out"), "w").write(r["refresh_token"])
open(os.path.join(d, "token.out"), "w").write(r["token"])
PY
  then
    ENV_SET_VAL="$(cat "$WORK/refresh.out")" env_set "$ENV_FILE" SLACK_CONFIG_REFRESH_TOKEN \
      || die "rotated, but could not save SLACK_CONFIG_REFRESH_TOKEN; generate a new token pair at api.slack.com/apps"
    ENV_SET_VAL="$(cat "$WORK/token.out")" env_set "$ENV_FILE" SLACK_CONFIG_TOKEN \
      || die "rotated, but could not save SLACK_CONFIG_TOKEN"
    rm -f "$WORK/refresh.out" "$WORK/token.out"
    info "saved the rotated SLACK_CONFIG_TOKEN and SLACK_CONFIG_REFRESH_TOKEN to $ENV_FILE"
  else
    warn "tooling.tokens.rotate failed; using SLACK_CONFIG_TOKEN as it is (regenerate the pair at api.slack.com/apps if it has expired)"
  fi
  rm -f "$WORK/refresh.in"
fi

TOKEN="$(envval SLACK_CONFIG_TOKEN)"
[[ -n "$TOKEN" ]] || die "SLACK_CONFIG_TOKEN is empty (api.slack.com/apps > Your App Configuration Tokens; also set SLACK_CONFIG_REFRESH_TOKEN to rotate it)"
APP_ID="$(envval SLACK_APP_ID)"
# The token goes in a header file, never argv.
( umask 077; printf 'Authorization: Bearer %s\n' "$TOKEN" > "$WORK/auth.hdr" )
unset TOKEN

if (( ICON_ONLY )); then
  [[ -n "$APP_ID" ]] || die "--icon needs SLACK_APP_ID in $ENV_FILE"
  [[ -f "$ICON" ]] || die "missing $ICON"
  step "Calling apps.icon.set"
  curl -sS -m 30 -H @"$WORK/auth.hdr" -F "app_id=$APP_ID" -F "file=@$ICON;type=image/png" \
    "https://slack.com/api/apps.icon.set" > "$WORK/resp.json" || die "apps.icon.set request failed"
  python3 - "$WORK/resp.json" <<'PY' || die "apps.icon.set was rejected; upload $ICON by hand (Basic Information > Display Information > App icon)"
import json, sys
r = json.load(open(sys.argv[1]))
if not r.get("ok"):
    sys.exit(f"  error: {r.get('error')}")
PY
  info "App icon set. Slack can take a few minutes to show it."
  exit 0
fi

if (( UPDATE )); then
  [[ -n "$APP_ID" ]] || die "--update needs SLACK_APP_ID in $ENV_FILE"
  METHOD=apps.manifest.update
else
  [[ -z "$APP_ID" ]] || die "SLACK_APP_ID is already set; pass --update to change that app (refusing to create a second one)"
  METHOD=apps.manifest.create
fi
ARGS=(--data-urlencode "manifest@$MANIFEST")
(( UPDATE )) && ARGS+=(--data-urlencode "app_id=$APP_ID")

step "Calling $METHOD"
curl -sS -m 30 -H @"$WORK/auth.hdr" "${ARGS[@]}" "https://slack.com/api/$METHOD" > "$WORK/resp.json" \
  || die "$METHOD request failed"
python3 - "$WORK/resp.json" <<'PY' || die "$METHOD was rejected"
import json, sys
r = json.load(open(sys.argv[1]))
if not r.get("ok"):
    errs = "; ".join(f"{e.get('pointer','')}: {e.get('message','')}" for e in r.get("errors", []))
    sys.exit(f"  error: {r.get('error')} {errs}".rstrip())
if r.get("app_id"):
    print(f"  app_id: {r['app_id']}")
if r.get("oauth_authorize_url"):
    print(f"  install: {r['oauth_authorize_url']}")
PY

info "Next steps:"
if (( UPDATE )); then
  echo "  1. If scopes changed, reinstall the app to the workspace (Install App > Reinstall)."
else
  echo "  1. Set SLACK_APP_ID in $ENV_FILE to the app_id above."
  echo "  2. Install the app to the workspace (Install App, or the install URL above)."
  echo "  3. Copy into $ENV_FILE (never into git):"
  echo "       Basic Information > Signing Secret       -> SLACK_SIGNING_SECRET"
  echo "       Basic Information > Client ID / Secret   -> SLACK_CLIENT_ID / SLACK_CLIENT_SECRET"
  echo "       OAuth & Permissions > Bot User OAuth Token -> SLACK_BOT_TOKEN (xoxb-)"
  echo "       auth.test user_id / team_id              -> SLACK_BOT_USER_ID / SLACK_TEAM_ID"
  echo "  4. Run fill-dev-secrets.sh and set-edge-secrets.sh, then verify the Event Subscriptions URL."
  echo "  5. Set the app icon: create-app.sh --icon (or upload apps/slack/icon.png under Basic Information)."
fi
