#!/usr/bin/env bash
# Save an Atlassian session for the live Jira e2e projects (features, live).
#   bash apps/jira/e2e/save-session.sh
# Opens a headed Chromium at https://$JIRA_E2E_SITE, fills JIRA_USERNAME and JIRA_PASSWORD on id.atlassian.com, then waits
# for you to finish 2FA (or any other challenge) until Jira shows its home page; press Enter here (with no terminal, touch
# the .auth/jira.json.continue file it names). With JIRA_E2E_JSM_SITE set it then opens that site too. Writes
# apps/jira/e2e/.auth/jira.json (gitignored). Re-run when the live specs skip with "Jira session expired".
# Reads apps/jira/.env.test only; prints no secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"

case "${1:-}" in
  -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  "") ;;
  *) die "unknown argument: $1" ;;
esac

envval() { # key file
  [[ -f "$2" ]] || return 0
  sed -n "s/^$1=//p" "$2" | tail -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//"
}
TEST_ENV="$ROOT/apps/jira/.env.test"
SITE="${JIRA_E2E_SITE:-$(envval JIRA_E2E_SITE "$TEST_ENV")}"
SITE="${SITE#https://}"; SITE="${SITE%/}"
[[ -n "$SITE" ]] || die "JIRA_E2E_SITE is not set (apps/jira/.env.test), e.g. your-site-sandbox.atlassian.net"
[[ "$SITE" =~ ^[A-Za-z0-9][A-Za-z0-9-]*\.atlassian\.net$ ]] || die "JIRA_E2E_SITE must be a bare <site>.atlassian.net host"
[[ "$SITE" == *sandbox* ]] || die "JIRA_E2E_SITE must be a sandbox site (its host must contain 'sandbox')"
JSM_SITE="${JIRA_E2E_JSM_SITE:-$(envval JIRA_E2E_JSM_SITE "$TEST_ENV")}"
JSM_SITE="${JSM_SITE#https://}"; JSM_SITE="${JSM_SITE%/}"
[[ -z "$JSM_SITE" || "$JSM_SITE" =~ ^[A-Za-z0-9][A-Za-z0-9-]*\.atlassian\.net$ ]] || die "JIRA_E2E_JSM_SITE must be a bare <site>.atlassian.net host"
[[ "$JSM_SITE" == "$SITE" ]] && JSM_SITE=""
JIRA_USERNAME="${JIRA_USERNAME:-$(envval JIRA_USERNAME "$TEST_ENV")}"
JIRA_PASSWORD="${JIRA_PASSWORD:-$(envval JIRA_PASSWORD "$TEST_ENV")}"
[[ -n "$JIRA_USERNAME" ]] || die "JIRA_USERNAME is not set (apps/jira/.env.test)"
[[ -n "$JIRA_PASSWORD" ]] || warn "JIRA_PASSWORD is not set; type the password in the browser"

AUTH="$ROOT/apps/jira/e2e/.auth/jira.json"
mkdir -p "$(dirname "$AUTH")"
step "sign in to Jira (https://$SITE)"
cd "$ROOT" || exit 1
SITE="$SITE" JSM_SITE="$JSM_SITE" JIRA_USERNAME="$JIRA_USERNAME" JIRA_PASSWORD="$JIRA_PASSWORD" AUTH_OUT="$AUTH" node --input-type=module <<'JS'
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
await page.goto(`https://${process.env.SITE}/jira/your-work`)
try {
  const user = page.locator('#username, input[name="username"]').first()
  await user.waitFor({ timeout: 30_000 })
  await user.fill(process.env.JIRA_USERNAME)
  await page.locator('#login-submit, button[type="submit"]').first().click()
  if (process.env.JIRA_PASSWORD) {
    const pass = page.locator('#password, input[name="password"]').first()
    await pass.waitFor({ timeout: 30_000 })
    await pass.fill(process.env.JIRA_PASSWORD)
    await page.locator('#login-submit, button[type="submit"]').first().click()
  }
} catch {
  console.log('The sign-in form did not appear as expected; finish signing in by hand.')
}
await wait('Complete 2FA until Jira shows its home page, then press Enter... ')
if (process.env.JSM_SITE) {
  console.log(`Visiting https://${process.env.JSM_SITE}; sign in there too if it asks.`)
  await page.goto(`https://${process.env.JSM_SITE}/jira/your-work`).catch(() => {})
  await wait('Once the JSM site shows its home page (signed in), press Enter... ')
}
await ctx.storageState({ path: process.env.AUTH_OUT })
await browser.close()
console.log(`saved ${process.env.AUTH_OUT}`)
JS
rc=$?
[[ $rc -eq 0 ]] || die "saving the session failed (exit $rc)"
chmod 600 "$AUTH" 2>/dev/null || true
info "saved $AUTH; verify with: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=setup"
