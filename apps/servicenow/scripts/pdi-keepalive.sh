#!/usr/bin/env bash
# Keep a Personal Developer Instance from being reclaimed: a PDI 90+ days old is reclaimed after 10 days without a
# /login.do sign-in (visiting developer.servicenow.com does not count). Signs in headlessly as SERVICENOW_USERNAME.
#   pdi-keepalive.sh
# Run it weekly (launchd or cron). Exits non-zero when the sign-in fails, lands on the change-password page
# (login_cpw.do: the password needs a reset) or the instance is hibernating (wake it from the developer portal).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
case "${1:-}" in -h|--help) sed -n '2,6p' "$0"; exit 0 ;; "") ;; *) die "unknown argument: $1" ;; esac
BASE="$(envval SERVICENOW_INSTANCE_URL)"; BASE="${BASE%/}"
[[ "$BASE" =~ ^https://[A-Za-z0-9.-]+$ ]] || die "SERVICENOW_INSTANCE_URL must be a bare https origin in $ENV_FILE"
[[ -n "$(envval SERVICENOW_USERNAME)" && -n "$(envval SERVICENOW_PASSWORD)" ]] \
  || die "pdi-keepalive.sh signs in through the browser form: set SERVICENOW_USERNAME and SERVICENOW_PASSWORD in $ENV_FILE"
PW_CORE="$ROOT/node_modules/playwright-core"
[[ -d "$PW_CORE" ]] || die "playwright-core is not installed: npm install at the repo root"

# Credentials reach node through its environment only, never argv.
SN_BASE="$BASE" SN_USER="$(envval SERVICENOW_USERNAME)" SN_PASS="$(envval SERVICENOW_PASSWORD)" PW_CORE="$PW_CORE" node - <<'JS'
const { chromium } = require(process.env.PW_CORE)
const base = process.env.SN_BASE
;(async () => {
  const browser = await chromium.launch()
  try {
    const page = await (await browser.newContext()).newPage()
    const first = await page.goto(`${base}/login.do`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    const html = await page.content()
    if (!(await page.$('#user_name')) || /hibernat/i.test(html)) {
      console.error(`no sign-in form at ${base}/login.do (HTTP ${first?.status()}): the instance is probably hibernating; wake it from developer.servicenow.com`)
      process.exit(2)
    }
    await page.fill('#user_name', process.env.SN_USER)
    await page.fill('#user_password', process.env.SN_PASS)
    await Promise.all([page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {}), page.click('#sysverb_login')])
    const path = new URL(page.url()).pathname
    if (path.startsWith('/login_cpw.do')) { console.error('signed in, but the password must be changed (login_cpw.do); reset it and update .env'); process.exit(3) }
    if (path.startsWith('/login.do') || (await page.$('#user_password'))) { console.error('sign-in failed: check SERVICENOW_USERNAME / SERVICENOW_PASSWORD'); process.exit(4) }
    console.log(`  signed in at ${new Date().toISOString()} (${path})`)
  } finally {
    await browser.close()
  }
})().catch((e) => { console.error(e.message); process.exit(1) })
JS
echo "ok"
