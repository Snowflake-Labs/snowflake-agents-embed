/**
 * Tableau host logic on the real extension build against the fake Tableau API (T1, every PR):
 * write-back allowed / author-disabled / ceiling-denied, the context preamble and summary data budgets,
 * the Configure dialog, and the OAuth sign-in state machine.
 */
import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SEED, type FakeSeed } from './fakeTableau.js'
import { HARNESS_ORIGIN, HARNESS_SID, harnessAsk, harnessComposer, openHarness, type HarnessOptions } from './harness.js'
import { textTurn } from './sse.js'

const ALL_KINDS = ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks']
const WRITEBACK_ON = { allowWriteback: true, writebackKinds: ALL_KINDS }

const actionReply = (action: Record<string, unknown>) =>
  textTurn(`Done.\n\n\`\`\`tableau-action\n${JSON.stringify(action)}\n\`\`\``)

function seedWith(context: Record<string, unknown>): FakeSeed {
  return { ...DEFAULT_SEED, settings: { 'agents-embed-context': JSON.stringify(context) } }
}

/** Every `text` string in a run body's messages, joined (the preamble rides on the user text). */
function sentText(body: Record<string, unknown> | undefined): string {
  const out: string[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'text' && typeof x === 'string') out.push(x)
        else walk(x)
      }
    }
  }
  walk(body?.messages)
  return out.join('\n')
}

/** Run `fn` in the page against window.__fakeTableau. */
const fake = <T>(page: Page, fn: (f: any) => T) =>
  page.evaluate(`(${fn.toString()})(globalThis.__fakeTableau)`) as Promise<Awaited<T>>

async function askAction(page: Page, opts: HarnessOptions, action: Record<string, unknown>) {
  const h = await openHarness(page, { reply: () => actionReply(action), ...opts })
  await harnessAsk(page, 'change the dashboard')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/)
  return { h, turn }
}

test.describe('W write-back', () => {
  test('W1 applyFilter runs once and changes the dashboard filter', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'applyFilter', field: 'Region', values: ['West'] })
    await expect(turn.locator('.tableau-action-status')).toContainText(/Filter Region = West applied/)
    const calls = (await h.tableauCalls()).filter((c) => c.method === 'applyFilterAsync')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0].args.slice(0, 2)).toEqual(['Region', ['West']])
    expect(await fake(page, (f) => f.filter('Sale Map', 'Region').values)).toEqual(['West'])
    // Auto-runs once: a re-render must not apply it again.
    const n = calls.length
    await page.waitForTimeout(500)
    expect((await h.tableauCalls()).filter((c) => c.method === 'applyFilterAsync')).toHaveLength(n)
  })

  test('W2 changeParameter sets the parameter', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'changeParameter', parameter: 'Commission Rate', value: '15%' })
    await expect(turn.locator('.tableau-action-status')).toContainText('Parameter Commission Rate set to')
    expect(await fake(page, (f) => f.param('Commission Rate'))).toBe('15%')
  })

  test('W3 clearFilter and a range filter reach the API', async ({ page }) => {
    const { h, turn } = await askAction(page, {
      ceiling: WRITEBACK_ON,
      reply: (n) => n === 1
        ? actionReply({ action: 'clearFilter', field: 'Region' })
        : actionReply({ action: 'applyFilter', field: 'Order Date', range: { min: '2023-01-01' } }),
    }, {})
    await expect(turn.locator('.tableau-action-status')).toContainText('Filter Region cleared')
    await harnessAsk(page, 'only 2023 onward')
    await expect(page.locator('.turn-assistant').last().locator('.tableau-action-status')).toContainText('Filter Order Date set')
    const methods = (await h.tableauCalls()).map((c) => c.method)
    expect(methods).toContain('clearFilterAsync')
    expect(methods).toContain('applyRangeFilterAsync')
    expect(await fake(page, (f) => f.filter('Sale Map', 'Order Date').min)).toBe('2023-01-01')
  })

  test('W4 selectMarks selects on the named worksheet', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'selectMarks', worksheet: 'Sale Map', field: 'Country/Region', values: ['United States'] })
    await expect(turn.locator('.tableau-action-status')).toContainText('Selected Country/Region = United States on Sale Map')
    expect((await h.tableauCalls()).some((c) => c.method === 'selectMarksByValueAsync' && c.worksheet === 'Sale Map')).toBe(true)
  })

  test('W5 the admin ceiling off denies every action', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: { allowWriteback: false } }, { action: 'applyFilter', field: 'Region', values: ['West'] })
    await expect(turn.locator('.tableau-action-error')).toHaveText('Write-back is disabled by the admin ceiling.')
    expect((await h.tableauCalls()).filter((c) => c.method !== 'displayDialogAsync')).toHaveLength(0)
  })

  test('W6 a kind outside the ceiling is denied', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: { allowWriteback: true, writebackKinds: ['applyFilter'] } }, { action: 'changeParameter', parameter: 'Commission Rate', value: '15%' })
    await expect(turn.locator('.tableau-action-error')).toHaveText('Action "changeParameter" is not allowed.')
    expect(await fake(page, (f) => f.param('Commission Rate'))).toBe('10%')
    expect(await h.tableauCalls()).toHaveLength(0)
  })

  test('W7 a kind the author disabled is denied even when the ceiling allows it', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: WRITEBACK_ON, seed: seedWith({ writebackKinds: ['clearFilter'] }) }, { action: 'applyFilter', field: 'Region', values: ['West'] })
    await expect(turn.locator('.tableau-action-error')).toHaveText('Action "applyFilter" is not allowed.')
    expect((await h.tableauCalls()).filter((c) => c.method === 'applyFilterAsync')).toHaveLength(0)
  })

  test('W8 an author who saved no kinds gets none', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: WRITEBACK_ON, seed: seedWith({ writebackKinds: [] }) }, { action: 'applyFilter', field: 'Region', values: ['West'] })
    await expect(turn.locator('.tableau-action-error')).toContainText('not allowed')
    expect((await h.tableauCalls()).filter((c) => c.method === 'applyFilterAsync')).toHaveLength(0)
  })

  test('W9 an invalid action block shows an error and calls nothing', async ({ page }) => {
    const h = await openHarness(page, { ceiling: WRITEBACK_ON, reply: () => textTurn('Done.\n\n```tableau-action\n{not json\n```') })
    await harnessAsk(page, 'change it')
    await expect(page.locator('.turn-assistant').last().locator('.tableau-action-error')).toHaveText('Invalid tableau-action JSON.')
    expect(await h.tableauCalls()).toHaveLength(0)
  })
})

test.describe('P context preamble', () => {
  test('P1 dashboard, filters and parameters are sent; the write-back hint only when allowed', async ({ page }) => {
    const h = await openHarness(page, { ceiling: WRITEBACK_ON })
    await harnessAsk(page, 'what am I looking at')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('Context — the user is viewing the Tableau dashboard "Overview".')
    expect(text).toMatch(/Parameters: .*Commission Rate = 10%/)
    expect(text).toContain('When the user asks to change the dashboard')
    expect(text).toContain('Allowed actions: applyFilter, clearFilter, changeParameter, selectMarks.')
    expect(text).toContain('what am I looking at')
    expect(text).not.toContain('Summary data (')
  })

  test('P2 no write-back hint when the ceiling denies write-back', async ({ page }) => {
    const h = await openHarness(page)
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('Overview')
    expect(text).not.toContain('tableau-action')
  })

  test('P3 a dashboard filter change updates the next preamble', async ({ page }) => {
    const h = await openHarness(page)
    await harnessAsk(page, 'first')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    await fake(page, (f) => f.userSetFilter('Sale Map', 'Region', ['East']))
    await page.waitForTimeout(300)
    await harnessAsk(page, 'second')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(sentText(h.runBodies()[1])).toMatch(/Filters: .*Region.*East/)
  })

  test('P4 author toggles drop dashboard name and parameters, and notes are sent', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ includeDashboardName: false, includeParameters: false, customNotes: 'Fiscal year starts in Feb.' }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).not.toContain('Tableau dashboard "Overview"')
    expect(text).not.toContain('Commission Rate')
    expect(text).toContain('Notes: Fiscal year starts in Feb.')
  })
})

test.describe('D summary data', () => {
  test('D1 summary data is sent when the author enables it', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ includeSummaryData: true, summaryWorksheets: ['Sale Map'] }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('Summary data (Sale Map, capped to 100 rows):\nRegion,Sales\nCentral,501239')
    expect(text).toContain('West,725458')
    expect(text).not.toContain('Summary data (Sales by Segment')
  })

  test('D2 the author row cap applies', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ includeSummaryData: true, summaryWorksheets: ['Sale Map'], maxSummaryRows: 2 }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('capped to 2 rows')
    expect(text).toContain('East,678781')
    expect(text).not.toContain('South,391722')
  })

  test('D3 the admin ceiling clamps a larger author cap at runtime (finding 1)', async ({ page }) => {
    const h = await openHarness(page, {
      ceiling: { maxSummaryRows: 1 },
      seed: seedWith({ includeSummaryData: true, summaryWorksheets: ['Sale Map'], maxSummaryRows: 100 }),
    })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('capped to 1 rows')
    expect(text).not.toContain('East,678781')
  })

  test('D4 the admin ceiling can turn summary data off', async ({ page }) => {
    const h = await openHarness(page, {
      ceiling: { allowSummaryData: false },
      seed: seedWith({ includeSummaryData: true }),
    })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(sentText(h.runBodies()[0])).not.toContain('Summary data (')
  })

  test('D5 the byte budget truncates the CSV', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ includeSummaryData: true, summaryWorksheets: ['Sale Map'], maxSummaryBytes: 30 }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('# truncated to 30 bytes')
    expect(text).not.toContain('West,725458')
  })
})

test.describe('C configure', () => {
  test('C1 the Configure menu opens the dialog with the ceiling payload and re-reads settings', async ({ page }) => {
    const h = await openHarness(page, { ceiling: { allowWriteback: true, writebackKinds: ['applyFilter'] } })
    await expect.poll(() => fake(page, (f) => typeof f.contextMenu.configure)).toBe('function')
    // Simulate the dialog saving new author settings, then Tableau resolving the dialog.
    await fake(page, (f) => {
      f.settings['agents-embed-context'] = JSON.stringify({ customNotes: 'Saved from Configure.' })
      return f.contextMenu.configure()
    })
    const dialog = (await h.tableauCalls()).find((c) => c.method === 'displayDialogAsync')!
    expect(String(dialog.args[0])).toMatch(/config\.html/)
    expect(JSON.parse(String(dialog.args[1]))).toMatchObject({ allowWriteback: true, writebackKinds: ['applyFilter'] })

    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(sentText(h.runBodies()[0])).toContain('Notes: Saved from Configure.')
  })

  test('C2 the Configure dialog clamps saved settings to the ceiling', async ({ page }) => {
    const ceiling = { allowSummaryData: true, maxSummaryRows: 50, allowWriteback: true, writebackKinds: ['applyFilter', 'clearFilter'] }
    const h = await openHarness(page, {
      ceiling,
      seed: {
        ...seedWith({ includeSummaryData: true, maxSummaryRows: 400, writebackKinds: ['applyFilter', 'changeParameter'] }),
        dialogPayload: JSON.stringify(ceiling),
      },
    })
    await page.goto(`${HARNESS_ORIGIN}/config.html`)
    await expect(page.getByRole('heading', { name: 'Configure Snowflake Agents' })).toBeVisible()
    await expect(page.getByLabel('Change parameter')).toBeDisabled()
    await expect(page.getByLabel('Select marks')).toBeDisabled()
    await page.getByLabel('Clear filter').check()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => (await h.tableauCalls()).some((c) => c.method === 'closeDialog')).toBe(true)

    const saved = JSON.parse(await fake(page, (f) => f.settings['agents-embed-context']))
    expect(saved.maxSummaryRows).toBe(50)
    expect(saved.includeSummaryData).toBe(true)
    expect([...saved.writebackKinds].sort()).toEqual(['applyFilter', 'clearFilter'])
  })

  test('C3 with write-back off in the ceiling the dialog saves no kinds', async ({ page }) => {
    const ceiling = { allowSummaryData: false, maxSummaryRows: 500, allowWriteback: false, writebackKinds: [] }
    await openHarness(page, {
      ceiling,
      seed: { ...seedWith({ includeSummaryData: true, writebackKinds: ['applyFilter'] }), dialogPayload: JSON.stringify(ceiling) },
    })
    await page.goto(`${HARNESS_ORIGIN}/config.html`)
    await expect(page.getByLabel('Summary data')).toBeDisabled()
    await expect(page.getByText('Write-back is locked by the admin ceiling.')).toBeVisible()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => fake(page, (f) => f.settings['agents-embed-context'] ?? '')).toContain('writebackKinds')
    const saved = JSON.parse(await fake(page, (f) => f.settings['agents-embed-context']))
    expect(saved.includeSummaryData).toBe(false)
    expect(saved.writebackKinds).toEqual([])
  })
})

test.describe('O OAuth sign-in', () => {
  test('O1 a stored sid is polled and the chat opens without a prompt', async ({ page }) => {
    const h = await openHarness(page)
    expect(h.callsTo('POST', '/oauth/poll')[0]?.body).toEqual({ sid: HARNESS_SID })
    await expect(page.locator('.auth-error')).toHaveCount(0)
  })

  test('O2 signed out: Try again opens the broker popup, polls, and the chat opens', async ({ page, context }) => {
    const starts: string[] = []
    await context.route('**/oauth/start**', (route) => {
      starts.push(route.request().url())
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>harness broker</p>' })
    })
    const h = await openHarness(page, { signedOut: true })
    const gate = page.locator('.auth-error')
    await expect(gate).toContainText('Sign in to Snowflake')
    const [popup] = await Promise.all([page.waitForEvent('popup'), gate.getByRole('button', { name: 'Try again' }).click()])
    await expect.poll(() => starts.length).toBe(1)
    expect(new URL(starts[0]).searchParams.get('ticket')).toBe('harness-ticket')
    const init = h.callsTo('POST', '/oauth/init')[0]?.body as Record<string, unknown>
    expect(init.handle).toMatch(/^[0-9a-f]{64}$/)
    expect(init.tableauUser).toBe('e2e.user@example.com')

    await expect(harnessComposer(page)).toBeVisible({ timeout: 10_000 })
    const sid = await page.evaluate(() => sessionStorage.getItem('agents-embed-tableau-oauth-sid'))
    expect(sid).toBeTruthy()
    expect(sid).not.toBe(HARNESS_SID)
    // The handle is the SHA-256 of the sid the extension keeps; the sid itself never goes to /oauth/init.
    expect(JSON.stringify(init)).not.toContain(sid!)
    await popup.close().catch(() => {})

    // The sid survives a reload.
    await page.reload()
    await expect(harnessComposer(page)).toBeVisible({ timeout: 10_000 })
  })

  test('O3 an expired broker session shows the expiry message', async ({ page, context }) => {
    await context.route('**/oauth/start**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }))
    await openHarness(page, { signedOut: true, oauth: { afterInit: 'dead' } })
    await page.locator('.auth-error').getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.auth-error')).toContainText('Sign-in expired. Try again.', { timeout: 10_000 })
  })

  test('O4 a failing /oauth/init shows a retryable error', async ({ page }) => {
    await openHarness(page, { signedOut: true, oauth: { initStatus: 503 } })
    await page.locator('.auth-error').getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.auth-error')).toContainText('Could not start sign-in.')
  })

  test('O5 a 401 on agent:run refreshes the session and retries', async ({ page }) => {
    const h = await openHarness(page, { reply: (n) => (n === 1 ? { status: 401, body: 'expired' } : textTurn('After refresh.')) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toContainText('After refresh.')
    expect(h.callsTo('POST', '/oauth/refresh')[0]?.body).toEqual({ sid: HARNESS_SID })
    expect(h.runBodies()).toHaveLength(2)
  })
})

test.describe('N edge session', () => {
  test('N1 behind the edge the stored sid is traded for a session; /api carries only X-Edge-Session', async ({ page }) => {
    const h = await openHarness(page, { edge: true })
    expect(h.callsTo('POST', '/session/oauth')[0]?.body).toEqual({ sid: HARNESS_SID })
    expect(h.callsTo('POST', '/oauth/poll')).toHaveLength(0)
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toBeVisible()
    const api = h.calls.filter((c) => c.path.startsWith('/api/') && c.path !== '/api/config')
    expect(api.length).toBeGreaterThan(0)
    for (const c of api) {
      expect(c.headers['x-edge-session'], c.path).toBe('harness-edge-session-1')
      expect(c.headers['x-user-access-token'], c.path).toBeUndefined()
      expect(JSON.stringify(c.headers), c.path).not.toContain(HARNESS_SID)
    }
  })

  test('N2 signed out behind the edge: the popup sign-in ends in a minted session', async ({ page, context }) => {
    await context.route('**/oauth/start**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }))
    const h = await openHarness(page, { signedOut: true, edge: true })
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('.auth-error').getByRole('button', { name: 'Try again' }).click()])
    await expect(harnessComposer(page)).toBeVisible({ timeout: 10_000 })
    expect(h.callsTo('POST', '/session/oauth').length).toBeGreaterThan(0)
    await popup.close().catch(() => {})
  })

  test('N3 a 401 behind the edge refreshes the sid, re-mints the session and retries', async ({ page }) => {
    const h = await openHarness(page, { edge: true, reply: (n) => (n === 1 ? { status: 401, body: 'expired' } : textTurn('After re-mint.')) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toContainText('After re-mint.')
    expect(h.callsTo('POST', '/oauth/refresh')[0]?.body).toEqual({ sid: HARNESS_SID })
    const runs = h.callsTo('POST', '/api/agent/run')
    expect(runs.map((c) => c.headers['x-edge-session'])).toEqual(['harness-edge-session-1', 'harness-edge-session-2'])
  })
})
