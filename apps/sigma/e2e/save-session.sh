#!/usr/bin/env bash
# Save a Sigma SSO session for the live e2e projects (there is no Sigma test user and no API credentials).
#   bash apps/sigma/e2e/save-session.sh [--snowflake-url URL]
# Opens a headed Chromium at SIGMA_ORG_URL. Sign in through your normal SSO, wait for the home page, then
# press Enter here (with no terminal, touch the .auth/sigma.json.continue file it names). It then visits the Snowflake account URL (SNOWFLAKE_ACCOUNT_URL, or derived from
# SNOWFLAKE_ACCOUNT) so the Snowflake SSO cookies the OAuth popup needs are saved too.
# Writes apps/sigma/e2e/.auth/sigma.json (gitignored; CI gets it base64 from SIGMA_STORAGE_STATE). Re-run when the
# live specs skip with "Sigma session expired". Reads apps/sigma/.env.test; prints no secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"

SF_URL="${SNOWFLAKE_ACCOUNT_URL:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --snowflake-url) SF_URL="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

envval() { # key file
  [[ -f "$2" ]] || return 0
  sed -n "s/^$1=//p" "$2" | tail -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//"
}
TEST_ENV="$ROOT/apps/sigma/.env.test"
APP_ENV="$ROOT/apps/sigma/.env"
ORG_URL="${SIGMA_ORG_URL:-$(envval SIGMA_ORG_URL "$TEST_ENV")}"
[[ -n "$ORG_URL" ]] || die "SIGMA_ORG_URL is not set (apps/sigma/.env.test), e.g. https://app.sigmacomputing.com/<org>"
if [[ -z "$SF_URL" ]]; then
  ACCOUNT="${SNOWFLAKE_ACCOUNT:-$(envval SNOWFLAKE_ACCOUNT "$APP_ENV")}"
  [[ -n "$ACCOUNT" ]] && SF_URL="https://$(printf '%s' "$ACCOUNT" | tr 'A-Z_' 'a-z-').snowflakecomputing.com"
fi
[[ -n "$SF_URL" ]] || warn "no Snowflake account URL; the Snowflake SSO cookies will not be saved (set SNOWFLAKE_ACCOUNT_URL)"

AUTH="$ROOT/apps/sigma/e2e/.auth/sigma.json"
mkdir -p "$(dirname "$AUTH")"
step "sign in to Sigma ($ORG_URL)"
cd "$ROOT" || exit 1
SIGMA_ORG_URL="$ORG_URL" SF_URL="$SF_URL" AUTH_OUT="$AUTH" node --input-type=module <<'JS'
import { chromium } from '@playwright/test'
import { createInterface } from 'node:readline/promises'
import { existsSync, rmSync } from 'node:fs'

// No terminal (an agent or `!` shell): wait for the signal file instead of Enter.
const SIGNAL = `${process.env.AUTH_OUT}.continue`
const wait = async (msg) => {
  if (!process.stdin.isTTY) {
    console.log(`${msg.replace(/press Enter\.\.\. $/, '')}touch ${SIGNAL}`)
    while (!existsSync(SIGNAL)) await new Promise((r) => setTimeout(r, 1000))
    rmSync(SIGNAL)
    return
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  await rl.question(msg)
  rl.close()
}
const browser = await chromium.launch({ headless: false })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
await page.goto(process.env.SIGMA_ORG_URL)
await wait('Finish the Sigma SSO sign-in until you see your home page, then press Enter... ')
if (process.env.SF_URL) {
  console.log(`Visiting ${process.env.SF_URL}; sign in there too if it asks.`)
  await page.goto(process.env.SF_URL).catch(() => {})
  await wait('Once Snowflake shows its sign-in or home page (signed in), press Enter... ')
}
await ctx.storageState({ path: process.env.AUTH_OUT })
await browser.close()
console.log(`saved ${process.env.AUTH_OUT}`)
JS
rc=$?
[[ $rc -eq 0 ]] || die "saving the session failed (exit $rc)"
chmod 600 "$AUTH" 2>/dev/null || true
info "saved $AUTH; verify with: npx playwright test --config apps/sigma/e2e/playwright.config.ts --project=setup"
