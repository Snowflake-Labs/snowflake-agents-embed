import { test, expect } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'
import type { ParamState } from './helpers/dashboard.js'
import { askForAction, filterSnapshot, openMocked, runAction, settled } from './helpers/flow.js'
import { actionMarkdown } from './helpers/agentMock.js'
import { ask } from './helpers/extension.js'

loadRepoEnv()

// Every write-back kind applies as soon as it appears; only the enabled writebackKinds gate it.

test.describe('write-back: clearFilter', () => {
  const regionNorth = async (
    page: import('@playwright/test').Page,
    opts: { reply?: string } = {},
  ) => {
    const s = await openMocked(page, { reply: opts.reply ?? actionMarkdown({ action: 'clearFilter', field: 'Region' }) })
    const sheets = await s.d.sheetNames()
    for (const sheet of sheets) {
      const has = (await s.d.filters(sheet)).some((f) => f.fieldName === 'Region')
      if (has || sheet === sheets[0]) await s.d.applyCategoricalAsUser(sheet, 'Region', ['North']).catch(() => {})
    }
    const before = await s.d.filters()
    expect(before.some((f) => f.fieldName === 'Region' && f.values?.join() === 'North'), 'setup Region=North').toBe(true)
    return { ...s, before }
  }

  test('B1b clearFilter applies without a prompt by default', async ({ page }) => {
    const s = await regionNorth(page)
    const ui = await askForAction(s)
    expect(await settled(ui)).toMatch(/Filter Region cleared on/)
    await expect(ui.getByRole('button')).toHaveCount(0)
    await expect.poll(async () => (await s.d.filters()).filter((f) => f.fieldName === 'Region' && !f.isAllSelected).length)
      .toBe(0)
  })

  test('B1c clear then apply in one reply switches Region with no prompt', async ({ page }) => {
    const reply = actionMarkdown({ action: 'clearFilter', field: 'Region' }) + '\n\n' +
      actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['South'] })
    const s = await regionNorth(page, { reply })
    await ask(s.page, s.ext, 'filter on south')
    const turn = s.ext.locator('.turn-assistant').last()
    await expect(turn.locator('.tableau-action-status')).toHaveCount(2, { timeout: 60_000 })
    await expect(turn.locator('.tableau-action-chip')).toHaveCount(0)
    await expect(turn.locator('.tableau-action-status').filter({ hasText: /Applying|Clearing/ })).toHaveCount(0, { timeout: 60_000 })
    await expect.poll(async () => (await s.d.filters()).some((f) => f.fieldName === 'Region' && f.values?.join() === 'South')).toBe(true)
  })

  test('B3 unknown field errors', async ({ page }) => {
    const { ui } = await runAction(page, { action: 'clearFilter', field: 'Not A Field' })
    expect(await settled(ui)).toMatch(/No filter named "Not A Field"/)
  })
})

/** A value different from the current one, in a form that exercises coercion. */
function nextValue(p: ParamState): { value: string; expect: (after: ParamState) => void } | undefined {
  if (p.allowableType === 'list' && p.allowable?.length) {
    const other = p.allowable.find((v) => v !== String(p.value)) ?? p.allowable[0]
    return { value: other.toLowerCase(), expect: (a) => expect(String(a.value)).toBe(other) }
  }
  const onStep = (n: number) => !p.step || Math.abs((n - (p.min ?? 0)) / p.step - Math.round((n - (p.min ?? 0)) / p.step)) < 1e-6
  const inRange = (n: number) => (p.min === undefined || n >= p.min) && (p.max === undefined || n <= p.max) && onStep(n)
  const pick = (candidates: number[]) => candidates.find((n) => n !== Number(p.value) && inRange(n))
  if (/float/.test(p.dataType)) {
    // "7%" → 0.07 when the parameter is a fraction; plain text otherwise.
    const fraction = p.max === undefined ? Number(p.value) <= 1 : p.max <= 1
    const target = pick(fraction ? [0.07, 0.08, 0.2] : [7, 8, 20, p.min ?? 0])
    if (target === undefined) return undefined
    return {
      value: fraction ? `${Math.round(target * 100)}%` : String(target),
      expect: (a) => expect(Number(a.value)).toBeCloseTo(target, 6),
    }
  }
  if (/int/.test(p.dataType)) {
    // One step either side of the current value respects min and step.
    const cur = Number(p.value)
    const target = pick([60000, ...(p.step ? [cur + p.step, cur - p.step] : []), 61000, 20, 10, p.min ?? 0])
    if (target === undefined) return undefined
    return { value: `£${target.toLocaleString('en-GB')}`, expect: (a) => expect(Number(a.value)).toBe(target) }
  }
  return undefined
}

test.describe('write-back: changeParameter', () => {
  test('B4 every editable parameter accepts a formatted value', async ({ page }) => {
    test.setTimeout(600_000)
    // Discover parameters once, then one fresh page per parameter.
    const probe = await openMocked(page)
    const params = (await probe.d.params()).filter((p) => p.name !== 'TableauServerUsername')
    const cases = params.map((p) => ({ p, next: nextValue(p) })).filter((c) => c.next)
    test.skip(!cases.length, 'Overview exposes no editable parameters')
    for (const { p, next } of cases) {
      await test.step(`${p.name} ← ${next!.value}`, async () => {
        const { ui, d } = await runAction(page, { action: 'changeParameter', parameter: p.name.toLowerCase(), value: next!.value })
        expect(await settled(ui)).toMatch(new RegExp(`Parameter ${p.name} set to`))
        next!.expect((await d.params()).find((x) => x.name === p.name)!)
      })
    }
  })

  test('B5 unknown parameter errors', async ({ page }) => {
    const { ui } = await runAction(page, { action: 'changeParameter', parameter: 'No Such Param', value: '1' })
    expect(await settled(ui)).toMatch(/Unknown parameter/)
  })
})

test.describe('write-back: selectMarks', () => {
  test('B6 Country/Region = United Kingdom on Sale Map', async ({ page }) => {
    const { ui, d } = await runAction(page, {
      action: 'selectMarks', worksheet: 'Sale Map', field: 'Country/Region', values: ['United Kingdom'],
    })
    expect(await settled(ui)).toMatch(/Selected Country\/Region = United Kingdom on Sale Map/)
    await expect.poll(async () => (await d.selectedMarks('Sale Map')).some((r) => r['Country/Region'] === 'United Kingdom'))
      .toBe(true)
  })

  test('B6b a value with no marks errors', async ({ page }) => {
    const { ui } = await runAction(page, {
      action: 'selectMarks', worksheet: 'Sale Map', field: 'Country/Region', values: ['Atlantis'],
    })
    expect(await settled(ui)).toMatch(/No marks on Sale Map match Country\/Region = Atlantis/)
  })

  test('B7 Segment = Consumer picks the sheet that shows Segment', async ({ page }) => {
    const { ui, d } = await runAction(page, { action: 'selectMarks', field: 'Segment', values: ['Consumer'] })
    const text = await settled(ui)
    const sheet = /on (.+)\.$/.exec(text)?.[1]
    expect(sheet, text).toBeTruthy()
    expect(sheet).not.toBe('Sale Map')
    await expect.poll(async () => (await d.selectedMarks(sheet!)).some((r) => r.Segment === 'Consumer')).toBe(true)
  })

  test('B8 unknown field errors', async ({ page }) => {
    const { ui } = await runAction(page, { action: 'selectMarks', field: 'Not A Field', values: ['x'] })
    expect(await settled(ui)).toMatch(/No worksheet shows "Not A Field"/)
  })
})

test('B9 author-disabled kind is not allowed', async ({ page }) => {
  const { ui, d, before } = await runAction(page, { action: 'selectMarks', field: 'Segment', values: ['Consumer'] },
    { settings: { writebackKinds: ['applyFilter'] } })
  await expect(ui).toHaveClass(/tableau-action-error/)
  await expect(ui).toHaveText(/Action "selectMarks" is not allowed/)
  expect(filterSnapshot(await d.filters())).toEqual(filterSnapshot(before))
})

test('B10 an empty author allowlist denies every action (default-deny)', async ({ page }) => {
  const { ui, d, before } = await runAction(page, { action: 'applyFilter', field: 'Region', values: ['West'] },
    { settings: { writebackKinds: [] } })
  await expect(ui).toHaveClass(/tableau-action-error/)
  await expect(ui).toHaveText(/Action "applyFilter" is not allowed/)
  expect(filterSnapshot(await d.filters())).toEqual(filterSnapshot(before))
})

test('B11 an identical action replayed in a later turn is not applied twice', async ({ page }) => {
  const s = await openMocked(page, { reply: actionMarkdown({ action: 'applyFilter', field: 'Region', values: ['South'] }) })
  const ui = await askForAction(s, 'filter on south')
  expect(await settled(ui)).toMatch(/Region/)
  await expect.poll(async () => (await s.d.filters()).some((f) => f.fieldName === 'Region' && f.values?.join() === 'South')).toBe(true)

  const sheet = (await s.d.filters()).find((f) => f.fieldName === 'Region' && f.sheet !== '(dashboard)')?.sheet ?? (await s.d.sheetNames())[0]
  await s.d.applyCategoricalAsUser(sheet, 'Region', ['North'])
  await ask(s.page, s.ext, 'again')
  await expect(s.ext.locator('.turn-assistant')).toHaveCount(2, { timeout: 60_000 })
  await expect(s.ext.locator('.turn-assistant').last().locator('.tableau-action-status')).not.toHaveText(/Applying|Preparing/, { timeout: 60_000 })
  expect((await s.d.filters()).some((f) => f.fieldName === 'Region' && f.values?.join() === 'North')).toBe(true)
})
