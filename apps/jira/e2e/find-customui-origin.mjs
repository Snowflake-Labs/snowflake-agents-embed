// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * Print the Forge Custom UI iframe origin of the installed app, for ALLOWED_ORIGIN in apps/jira/.env.
 * Each installation has its own https://<hash>.cdn.prod.atlassian-dev.net origin, so a re-install needs this again.
 *
 *   node apps/jira/e2e/find-customui-origin.mjs [--site <host>] [--issue <KEY-1>] [--timeout <seconds>] [--headed]
 *
 * Uses the saved Atlassian session the Jira e2e uses (apps/jira/e2e/.auth/jira.json, from save-session.sh), opens an
 * issue (the newest one you can see, unless --issue), opens the Snowflake Agent panel and reads the frame origin.
 * --site defaults to JIRA_E2E_SITE in apps/jira/.env.test. Read-only: it changes nothing in Jira. It prints origins
 * only, never cookies, tokens or full frame URLs.
 */
import { chromium } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// /search/jql refuses unbounded JQL (HTTP 400), so bound it by date.
const RECENT_JQL = 'updated >= -3650d ORDER BY updated DESC'

const HERE = dirname(fileURLToPath(import.meta.url))
const AUTH_FILE = resolve(HERE, '.auth/jira.json')
const TEST_ENV = resolve(HERE, '../.env.test')
const FORGE_ORIGIN = /^https:\/\/[a-z0-9-]+\.cdn\.prod\.atlassian-dev\.net$/
const APP_TITLE = /Snowflake Agent/
const USAGE = 'usage: node apps/jira/e2e/find-customui-origin.mjs [--site <host>] [--issue <KEY-1>] [--timeout <seconds>] [--headed]'

function fail(msg) {
  console.error(`find-customui-origin: ${msg}`)
  process.exit(1)
}

function envFileValue(path, key) {
  if (!existsSync(path)) return ''
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  return ''
}

function parseArgs(argv) {
  const opts = { site: '', issue: '', timeoutS: 90, headed: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) fail(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '--site') opts.site = next()
    else if (a === '--issue') opts.issue = next()
    else if (a === '--timeout') opts.timeoutS = Number(next())
    else if (a === '--headed') opts.headed = true
    else if (a === '-h' || a === '--help') {
      console.log(USAGE)
      process.exit(0)
    } else fail(`unknown argument: ${a}\n${USAGE}`)
  }
  return opts
}

/** The origin of a URL when it is a Forge Custom UI CDN origin, else ''. */
function forgeOrigin(url) {
  try {
    const o = new URL(url).origin
    return FORGE_ORIGIN.test(o) ? o : ''
  } catch {
    return ''
  }
}

const opts = parseArgs(process.argv.slice(2))
const site = (opts.site || process.env.JIRA_E2E_SITE || envFileValue(TEST_ENV, 'JIRA_E2E_SITE'))
  .replace(/^https:\/\//, '')
  .replace(/\/.*$/, '')
  .toLowerCase()
if (!/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(site)) fail('pass --site <site>.atlassian.net (or set JIRA_E2E_SITE in apps/jira/.env.test)')
if (opts.issue && !/^[A-Z][A-Z0-9_]{1,9}-\d+$/.test(opts.issue)) fail(`--issue ${opts.issue} is not an issue key`)
if (!Number.isFinite(opts.timeoutS) || opts.timeoutS < 10) fail('--timeout must be at least 10 seconds')
if (!existsSync(AUTH_FILE)) fail('no saved Jira session at apps/jira/e2e/.auth/jira.json: run bash apps/jira/e2e/save-session.sh first')

const browser = await chromium.launch({ headless: !opts.headed })
let code = 0
try {
  const ctx = await browser.newContext({ storageState: AUTH_FILE, viewport: { width: 1400, height: 900 } })
  const base = `https://${site}`
  let key = opts.issue
  if (!key) {
    // The session cookie authenticates this read; the response carries issue keys only.
    const res = await ctx.request.get(`${base}/rest/api/3/search/jql?jql=${encodeURIComponent(RECENT_JQL)}&maxResults=1&fields=summary`, {
      headers: { Accept: 'application/json' },
      maxRedirects: 0,
    })
    if (res.status() === 401 || res.status() === 403 || (res.status() >= 300 && res.status() < 400)) {
      throw new Error(`the saved session is not signed in to ${site} (HTTP ${res.status()}): rerun bash apps/jira/e2e/save-session.sh`)
    }
    if (!res.ok()) throw new Error(`issue search on ${site} answered HTTP ${res.status()}; pass --issue <KEY-1>`)
    key = (await res.json()).issues?.[0]?.key ?? ''
    if (!key) throw new Error(`no issue visible on ${site}; pass --issue <KEY-1>`)
  }

  const page = await ctx.newPage()
  const seen = new Set()
  page.on('request', (r) => {
    const o = forgeOrigin(r.url())
    if (o) seen.add(o)
  })
  console.log(`opening ${key} on ${site}`)
  await page.goto(`${base}/browse/${encodeURIComponent(key)}`, { waitUntil: 'domcontentloaded', timeout: opts.timeoutS * 1000 })
  if (new URL(page.url()).hostname !== site) throw new Error(`${site} redirected to ${new URL(page.url()).hostname}: rerun bash apps/jira/e2e/save-session.sh`)

  // Open the issue panel ("View app actions", then the app's item); Jira may already show it.
  const actions = page.getByRole('button', { name: 'View app actions' }).first()
  if (await actions.isVisible({ timeout: 30_000 }).catch(() => false)) {
    await actions.click()
    const item = page.getByRole('menuitem', { name: APP_TITLE }).first()
    if (await item.isVisible({ timeout: 10_000 }).catch(() => false)) await item.click()
    else await page.keyboard.press('Escape')
  }

  // The chat frame is the Forge frame with the composer; other Forge apps on the site have other origins.
  const deadline = Date.now() + opts.timeoutS * 1000
  let chat = ''
  while (!chat && Date.now() < deadline) {
    for (const f of page.frames()) {
      const o = forgeOrigin(f.url())
      if (!o) continue
      seen.add(o)
      const composer = f.getByTestId('lexical-composer-input').or(f.getByPlaceholder('Ask anything...')).first()
      if (await composer.isVisible().catch(() => false)) {
        chat = o
        break
      }
    }
    if (!chat) await page.waitForTimeout(1000)
  }

  if (chat) {
    console.log(`Custom UI origin: ${chat}`)
    console.log('Add it to ALLOWED_ORIGIN in apps/jira/.env (comma-separated), then run set-edge-secrets.sh and fill-secrets.sh --apply --restart.')
  } else if (seen.size) {
    console.log('The chat panel did not render, but these Forge frame origins loaded (one is the app if it is installed):')
    for (const o of seen) console.log(`  ${o}`)
    code = 1
  } else {
    console.error(`no Forge Custom UI frame on ${key} within ${opts.timeoutS} s: is the app installed on ${site}?`)
    code = 1
  }
} catch (err) {
  console.error(`find-customui-origin: ${err instanceof Error ? err.message : String(err)}`)
  code = 1
} finally {
  await browser.close()
}
process.exit(code)
