// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/** A1-A9: web-action fences, server ceiling ∩ allowedActions, onAction execution and results. */
import { expect, test } from '@playwright/test'
import { harnessAsk, openHarness, waitDone, type HarnessOptions } from './harness.js'
import { actionMarkdown } from './sse.js'

const withReply = (action: Record<string, unknown>, opts: HarnessOptions = {}): HarnessOptions =>
  ({ ...opts, reply: actionMarkdown(action) })

test('A1 setFilter runs once through onAction with its parameters', async ({ page }) => {
  const h = await openHarness(page, withReply({ action: 'setFilter', field: 'Region', op: 'eq', value: 'West' }))
  await harnessAsk(h.app, 'filter to West')
  await waitDone(h.app)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ kind: 'setFilter', field: 'Region', op: 'eq', value: 'West' })
  await expect(h.app.getByText('Applied setFilter')).toBeVisible()
  await expect.poll(async () => (await h.events()).some((e) => e.name === 'action')).toBe(true)
})

test('A2 a kind in the ceiling but not in allowedActions is not executed', async ({ page }) => {
  const h = await openHarness(page, withReply({ action: 'navigate', path: '/orders/1' }))
  await harnessAsk(h.app, 'open order 1')
  await waitDone(h.app)
  expect(await h.actions()).toHaveLength(0)
})

test('A3 a kind in allowedActions but not in the ceiling is not executed', async ({ page }) => {
  const h = await openHarness(page, withReply(
    { action: 'navigate', path: '/orders/1' },
    { ceiling: ['setFilter'], mount: { allowedActions: ['setFilter', 'navigate'] } },
  ))
  await harnessAsk(h.app, 'open order 1')
  await waitDone(h.app)
  expect(await h.actions()).toHaveLength(0)
})

test('A4 openUrl accepts https only', async ({ page }) => {
  const h = await openHarness(page, withReply({ action: 'openUrl', url: 'http://example.com' }, { mount: { allowedActions: ['openUrl'] } }))
  await harnessAsk(h.app, 'open it')
  await waitDone(h.app)
  await expect(h.app.getByText(/Only https links can be opened\./)).toBeVisible()
  expect(await h.actions()).toHaveLength(0)
})

test('A9 an https openUrl in a live answer waits for Confirm, then runs once', async ({ page }) => {
  // A prompt-injected answer must not open a page on its own, so openUrl never auto-runs (CONFIRM_KINDS).
  const h = await openHarness(page, withReply({ action: 'openUrl', url: 'https://example.com/report' }, { mount: { allowedActions: ['openUrl'] } }))
  await harnessAsk(h.app, 'open the report')
  await waitDone(h.app)
  const chip = h.app.locator('.writeback-action-chip').last()
  const confirm = chip.getByRole('button', { name: 'Confirm' })
  await expect(confirm).toBeVisible()
  await page.waitForTimeout(500)
  expect(await h.actions()).toHaveLength(0)
  await confirm.click()
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ kind: 'openUrl', url: 'https://example.com/report' })
})

test('A5 the page refusing an action shows its message', async ({ page }) => {
  const h = await openHarness(page, withReply(
    { action: 'setFilter', field: 'Region', op: 'eq', value: 'Mars' },
    { actionErrors: { setFilter: 'No such region: Mars' } },
  ))
  await harnessAsk(h.app, 'filter to Mars')
  await waitDone(h.app)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  await expect(h.app.getByText(/No such region: Mars/)).toBeVisible()
})

test('A6 a custom kind listed by name runs with its payload', async ({ page }) => {
  const h = await openHarness(page, withReply(
    { action: 'custom:open-order', payload: { orderId: 'CA-2017-152156' } },
    { mount: { allowedActions: ['custom:open-order'] } },
  ))
  await harnessAsk(h.app, 'open that order')
  await waitDone(h.app)
  await expect.poll(async () => (await h.actions()).length).toBe(1)
  expect((await h.actions())[0]).toEqual({ kind: 'custom:open-order', payload: { orderId: 'CA-2017-152156' } })
})

test('A7 the [Page actions] preamble lists only the effective kinds', async ({ page }) => {
  const h = await openHarness(page, { ceiling: ['setFilter', 'openUrl'], mount: { allowedActions: ['setFilter', 'navigate'] } })
  await harnessAsk(h.app, 'hi')
  await waitDone(h.app)
  const body = JSON.stringify(h.runBodies().at(-1))
  expect(body).toContain('[Page actions]')
  expect(body).toContain('setFilter')
  expect(body).not.toMatch(/"?navigate\{|openUrl/)
  expect(body).toContain('never say a change was made')
})

test('A8 with no effective kinds there is no [Page actions] preamble', async ({ page }) => {
  const h = await openHarness(page, { ceiling: [] })
  await harnessAsk(h.app, 'hi')
  await waitDone(h.app)
  expect(JSON.stringify(h.runBodies().at(-1))).not.toContain('[Page actions]')
})
