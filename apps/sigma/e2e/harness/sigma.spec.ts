/**
 * Sigma host logic on the real plugin build against the fake Sigma workbook (every PR):
 * write-back allowed / author-disabled / ceiling-denied, the context preamble and summary data budgets,
 * the editor panel and live config/variable updates, and the OAuth sign-in state machine.
 */
import { expect, test, type Page } from '@playwright/test'
import { harnessCallsTo, harnessControl } from '../helpers/controls.js'
import { DEFAULT_SEED, type FakeSeed } from './fakeSigma.js'
import { HARNESS_SID, harnessAsk, harnessComposer, openHarness, type HarnessOptions } from './harness.js'
import { textTurn } from './sse.js'

const ALL_KINDS = ['setControl', 'clearControl']
const WRITEBACK_ON = { allowWriteback: true, writebackKinds: ALL_KINDS }
const SID_KEY = 'agents-embed-sigma-oauth-sid'
const ACTION_UI = '.writeback-action-status, .writeback-action-error'

const actionReply = (action: Record<string, unknown>) =>
  textTurn(`Done.\n\n\`\`\`sigma-action\n${JSON.stringify(action)}\n\`\`\``)

function seedWith(config: Record<string, unknown>): FakeSeed {
  return { ...DEFAULT_SEED, config: { ...DEFAULT_SEED.config, ...config } }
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

/** Run `fn` in the page against window.__fakeSigma. */
const fake = <T>(page: Page, fn: (f: any) => T) =>
  page.evaluate(`(${fn.toString()})(globalThis.__fakeSigma)`) as Promise<Awaited<T>>

async function askAction(page: Page, opts: HarnessOptions, action: Record<string, unknown>) {
  const h = await openHarness(page, { reply: () => actionReply(action), ...opts })
  await harnessAsk(page, 'change the workbook')
  const turn = page.locator('.turn-assistant').last()
  await expect(turn).toHaveClass(/turn-status-done/)
  return { h, turn }
}

async function askPlain(page: Page, opts: HarnessOptions = {}): Promise<string> {
  const h = await openHarness(page, opts)
  await harnessAsk(page, 'hello')
  await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
  return sentText(h.runBodies()[0])
}

function manyRows(n: number, width = 8): FakeSeed {
  const pad = 'x'.repeat(width)
  const col = (f: (i: number) => unknown) => Array.from({ length: n }, (_, i) => f(i))
  return {
    ...DEFAULT_SEED,
    data: {
      'col-region': col((i) => `R${i}`),
      'col-category': col((i) => `${pad}${i}`),
      'col-order-date': col((i) => 1704067200000 + i * 86_400_000),
      'col-sales': col((i) => 100 + i),
    },
  }
}

test.describe('W write-back', () => {
  test('W1 setControl on a list control runs once and changes the workbook control', async ({ page }) => {
    const { h, turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Region', values: ['Central'] })
    void h
    await expect(turn.locator(ACTION_UI)).toContainText(/Set Region to Central/)
    const sets = (await harnessCallsTo(page, 'setVariable')).filter((a) => a[0] === 'region')
    expect(sets.length).toBeGreaterThan(0)
    expect(sets[0]).toEqual(['region', 'Central'])
    expect((await harnessControl(page, 'control1'))?.value).toEqual(['Central'])
    // Auto-runs once: a re-render must not apply it again.
    const n = sets.length
    await page.waitForTimeout(500)
    expect((await harnessCallsTo(page, 'setVariable')).filter((a) => a[0] === 'region')).toHaveLength(n)
  })

  test('W2 a number control is coerced from text to a number', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'min sales', value: '1500' })
    await expect(turn.locator(ACTION_UI)).toContainText(/Set Min Sales to 1500/)
    expect((await harnessCallsTo(page, 'setVariable')).find((a) => a[0] === 'min-sales')).toEqual(['min-sales', 1500])
    expect((await harnessControl(page, 'control2'))?.value).toBe(1500)
  })

  test('W3 a range control takes min and max', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Order Date', min: '2024-03-01', max: '2024-06-30' })
    await expect(turn.locator(ACTION_UI)).toContainText(/Set Order Date to 2024-03-01/)
    const value = (await harnessControl(page, 'control3'))?.value as { min: string; max: string }
    expect(value.min).toContain('2024-03-01')
    expect(value.max).toContain('2024-06-30')
  })

  test('W4 a range with only min leaves the other bound open', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Order Date', min: '2024-05-01' })
    await expect(turn.locator(ACTION_UI)).toContainText(/Set Order Date to 2024-05-01/)
    const value = (await harnessControl(page, 'control3'))?.value as { min: string; max: string | null }
    expect(value.min).toContain('2024-05-01')
    expect(value.max).toBeNull()
  })

  test('W5 clearControl empties the control', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'clearControl', control: 'Region' })
    await expect(turn.locator(ACTION_UI)).toContainText('Cleared Region.')
    expect((await harnessCallsTo(page, 'setVariable')).find((a) => a[0] === 'region')).toEqual(['region'])
    expect((await harnessControl(page, 'control1'))?.value).toEqual([])
  })

  test('W6 an unknown control is rejected and nothing is written', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Nope', value: 'x' })
    await expect(turn.locator(ACTION_UI)).toContainText(/"Nope" is not a control on this plugin\.$/)
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W7 setControl without a value and a range without bounds are rejected', async ({ page }) => {
    const first = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Region' })
    await expect(first.turn.locator(ACTION_UI)).toContainText('setControl on Region needs a value.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W8 a range control with no min or max is rejected', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', control: 'Order Date' })
    await expect(turn.locator(ACTION_UI)).toContainText('Order Date is a range; give min and/or max.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W9 a missing control name is rejected', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: WRITEBACK_ON }, { action: 'setControl', value: 'x' })
    await expect(turn.locator(ACTION_UI)).toContainText('control must be the name of a workbook control.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W10 Sigma not echoing the change reports it unconfirmed', async ({ page }) => {
    const h = await openHarness(page, { ceiling: WRITEBACK_ON, reply: () => actionReply({ action: 'setControl', control: 'Min Sales', value: '2000' }) })
    await fake(page, (f) => { f.dropVariableEcho = true })
    await harnessAsk(page, 'change the workbook')
    void h
    await expect(page.locator('.turn-assistant').last().locator(ACTION_UI)).toContainText(
      'Sent Min Sales to Sigma, but Sigma did not confirm the change. Check the control.',
      { timeout: 10_000 },
    )
  })

  test('W11 the admin ceiling denies write-back', async ({ page }) => {
    const { turn } = await askAction(page, { ceiling: { allowWriteback: false, writebackKinds: [] } }, { action: 'setControl', control: 'Region', values: ['East'] })
    await expect(turn.locator('.writeback-action-error')).toContainText('Write-back is disabled by the admin ceiling.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W12 a kind outside the ceiling is refused', async ({ page }) => {
    const { turn } = await askAction(
      page,
      { ceiling: { allowWriteback: true, writebackKinds: ['setControl'] } },
      { action: 'clearControl', control: 'Region' },
    )
    await expect(turn.locator('.writeback-action-error')).toContainText('Action "clearControl" is not allowed.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W13 write-back switched off in the editor panel is refused', async ({ page }) => {
    const { turn } = await askAction(
      page,
      { ceiling: WRITEBACK_ON, seed: seedWith({ writeback: false }) },
      { action: 'setControl', control: 'Region', values: ['East'] },
    )
    await expect(turn.locator('.writeback-action-error')).toBeVisible()
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })

  test('W14 with no control bound the author has no write-back kinds', async ({ page }) => {
    const text = await askPlain(page, {
      ceiling: WRITEBACK_ON,
      seed: seedWith({ control1: undefined, control2: undefined, control3: undefined }),
    })
    expect(text).not.toContain('sigma-action')
  })

  test('W15 invalid sigma-action JSON is reported', async ({ page }) => {
    await openHarness(page, { ceiling: WRITEBACK_ON, reply: () => textTurn('Done.\n\n```sigma-action\n{not json\n```') })
    await harnessAsk(page, 'change the workbook')
    const turn = page.locator('.turn-assistant').last()
    await expect(turn).toHaveClass(/turn-status-done/)
    await expect(turn.locator('.writeback-action-error')).toContainText('Invalid sigma-action JSON.')
    expect(await harnessCallsTo(page, 'setVariable')).toHaveLength(0)
  })
})

test.describe('P context preamble', () => {
  test('P1 names the workbook, the columns and the controls', async ({ page }) => {
    const text = await askPlain(page)
    expect(text).toContain('Context — the user is viewing a Sigma workbook.')
    expect(text).toContain('Columns: Region (text); Category (text); Order Date (datetime); Sales (number)')
    expect(text).toContain('Controls: Region (text-list) = West, East; Min Sales (number) = 1000; Order Date (date-range) = 2024-01-01 to 2024-12-31')
  })

  test('P2 the write-back hint is sent only when write-back is allowed', async ({ page }) => {
    const on = await askPlain(page, { ceiling: WRITEBACK_ON })
    expect(on).toContain('sigma-action')
    expect(on).toContain('setControl')
  })

  test('P3 no write-back hint when the ceiling denies it', async ({ page }) => {
    expect(await askPlain(page, { ceiling: { allowWriteback: false, writebackKinds: [] } })).not.toContain('sigma-action')
  })

  test('P4 the author notes ride along', async ({ page }) => {
    const text = await askPlain(page, { seed: seedWith({ notes: '  Focus on the West region.  ' }) })
    expect(text).toContain('Notes: Focus on the West region.')
  })

  test('P5 with no source element the preamble has no columns or data', async ({ page }) => {
    const text = await askPlain(page, { seed: seedWith({ source: undefined }) })
    expect(text).not.toContain('Data rows')
    expect(text).not.toContain('Columns:')
  })
})

test.describe('D summary data', () => {
  test('D1 sends the element rows as CSV', async ({ page }) => {
    const text = await askPlain(page)
    expect(text).toContain('Data rows (4, capped to 25 rows):')
    expect(text).toContain('Region,Category,Order Date,Sales')
    expect(text).toContain('West,Technology,2024-01-01T00:00:00.000Z,725458')
  })

  test('D2 only the chosen columns are sent', async ({ page }) => {
    const text = await askPlain(page, { seed: seedWith({ columns: ['col-region', 'col-sales'] }) })
    expect(text).toContain('Region,Sales')
    expect(text).toContain('West,725458')
    expect(text).not.toContain('Technology,2024')
  })

  test('D3 the author row cap applies and marks truncation', async ({ page }) => {
    const text = await askPlain(page, { seed: { ...manyRows(40), config: { ...DEFAULT_SEED.config, maxRows: '10' } } })
    expect(text).toContain('Data rows (10+, capped to 10 rows):')
    expect(text).toContain('R9,')
    expect(text).not.toContain('R10,')
  })

  test('D4 the admin ceiling clamps the author row cap', async ({ page }) => {
    const text = await askPlain(page, {
      ceiling: { allowSummaryData: true, maxSummaryRows: 5 },
      seed: { ...manyRows(40), config: { ...DEFAULT_SEED.config, maxRows: '100' } },
    })
    expect(text).toContain('Data rows (5+, capped to 5 rows):')
    expect(text).not.toContain('R5,')
  })

  test('D5 the author can turn row sharing off', async ({ page }) => {
    const text = await askPlain(page, { seed: seedWith({ includeData: false }) })
    expect(text).not.toContain('Data rows')
    expect(text).toContain('Columns:')
  })

  test('D6 the admin ceiling can forbid rows', async ({ page }) => {
    const text = await askPlain(page, { ceiling: { allowSummaryData: false, maxSummaryRows: 500 } })
    expect(text).not.toContain('Data rows')
  })

  test('D7 an oversized preamble is cut to the byte budget', async ({ page }) => {
    const text = await askPlain(page, {
      ceiling: { allowSummaryData: true, maxSummaryRows: 500 },
      seed: { ...manyRows(100, 400), config: { ...DEFAULT_SEED.config, maxRows: '100' } },
    })
    expect(text).toContain('# truncated to 16384 bytes')
  })
})

test.describe('C editor panel and live updates', () => {
  test('C1 the plugin registers its editor panel with the workbook', async ({ page }) => {
    await openHarness(page)
    await expect.poll(async () => (await harnessCallsTo(page, 'configureEditorPanel')).length).toBeGreaterThan(0)
    const options = (await harnessCallsTo(page, 'configureEditorPanel'))[0][0] as Array<{ name: string; type: string; label?: string }>
    const names = options.map((o) => o.name)
    for (const name of ['source', 'columns', 'control1', 'control2', 'control3', 'control4', 'control5', 'control6', 'agent', 'notes', 'includeData', 'maxRows', 'writeback']) {
      expect(names, name).toContain(name)
    }
    expect(options.find((o) => o.name === 'writeback')?.label).toBe('Let the agent change controls')
    expect(options.find((o) => o.name === 'includeData')?.label).toBe('Share data rows with the agent')
  })

  test('C2 an editor-panel change reaches the next message', async ({ page }) => {
    const h = await openHarness(page)
    await fake(page, (f) => f.setConfig({ notes: 'Saved from the editor panel.' }))
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(sentText(h.runBodies()[0])).toContain('Notes: Saved from the editor panel.')
  })

  test('C3 a viewer changing a control reaches the next message', async ({ page }) => {
    const h = await openHarness(page)
    await fake(page, (f) => f.userSetControl('control2', 2500))
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(sentText(h.runBodies()[0])).toContain('Min Sales (number) = 2500')
  })

  test('C4 new element data reaches the next message', async ({ page }) => {
    const h = await openHarness(page)
    await fake(page, (f) => f.setData({
      'col-region': ['North'],
      'col-category': ['Toys'],
      'col-order-date': [1704067200000],
      'col-sales': [42],
    }))
    await page.waitForTimeout(200)
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    const text = sentText(h.runBodies()[0])
    expect(text).toContain('North,Toys,2024-01-01T00:00:00.000Z,42')
    expect(text).not.toContain('West,Technology')
  })

  test('C5 the editor-panel agent overrides the default agent', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ agent: 'E2E_DB.AGENTS.OPS_AGENT' }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(h.runBodies()[0]?.agentFqn).toBe('E2E_DB.AGENTS.OPS_AGENT')
  })

  test('C6 an editor-panel agent the backend does not list falls back to the listed default', async ({ page }) => {
    const h = await openHarness(page, { seed: seedWith({ agent: 'DB.SCH.UNLISTED_AGENT' }) })
    await harnessAsk(page, 'hello')
    await expect(page.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/)
    expect(h.runBodies()[0]?.agentFqn).toBe('E2E_DB.AGENTS.SALES_AGENT')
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
    await expect(gate).toContainText('Sign in to Snowflake to chat from this workbook.')
    const [popup] = await Promise.all([page.waitForEvent('popup'), gate.getByRole('button', { name: 'Try again' }).click()])
    await expect.poll(() => starts.length).toBe(1)
    expect(new URL(starts[0]).searchParams.get('ticket')).toBe('harness-ticket')
    const init = h.callsTo('POST', '/oauth/init')[0]?.body as Record<string, unknown>
    expect(init.handle).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(init)).toEqual(['handle'])

    await expect(harnessComposer(page)).toBeVisible({ timeout: 10_000 })
    const sid = await page.evaluate((key) => sessionStorage.getItem(key), SID_KEY)
    expect(sid).toBeTruthy()
    expect(sid).not.toBe(HARNESS_SID)
    // The handle is the SHA-256 of the sid the plugin keeps; the sid itself never goes to /oauth/init.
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
