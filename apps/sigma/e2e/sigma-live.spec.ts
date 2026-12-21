import { test, expect } from '@playwright/test'
import { liveSkipReason, loadRepoEnv, workbookUrl } from './load-env.js'
import { overrideCeiling } from './helpers/agentMock.js'
import { ask, assertWritebackAllowed, composer, expectAssistantReply, newChat, openWorkbook } from './helpers/extension.js'

loadRepoEnv()

const URL = workbookUrl()
const ALLOW_WRITEBACK = { allowWriteback: true, writebackKinds: ['setControl', 'clearControl'] }

// Sigma has no configure dialog: the editor panel is Sigma-owned, so panel options are not driven here.
test.describe('Sigma workbook plugin', () => {
  test.beforeEach(() => {
    const why = liveSkipReason()
    test.skip(Boolean(why), why ?? '')
  })

  test('shell loads in the Worker iframe', async ({ page }) => {
    const ext = await openWorkbook(page, URL)
    await expect(composer(ext).first()).toBeVisible({ timeout: 60_000 })
    await expect(ext.getByText(/good morning|good afternoon|good evening|ask anything/i).first()).toBeVisible()
    await expect(ext.getByText(/agent|Select agent/i).first()).toBeVisible()
    await expect(ext.getByText(/Could not connect/i)).toHaveCount(0)
  })

  test('new chat asks a workbook question and gets an assistant reply', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openWorkbook(page, URL)
    await newChat(ext)
    await ask(page, ext, 'What is the total of Sales in this element?')
    await expect(ext.getByText(/Could not connect|session expired/i)).toHaveCount(0)
    await expectAssistantReply(ext, /sales|total|\d/i)
  })

  test('workbook controls are visible to the agent as context', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openWorkbook(page, URL)
    await newChat(ext)
    await ask(page, ext, 'What controls and filters are set in this workbook?')
    await expectAssistantReply(ext, /control|filter|region|sales|date|none/i)
  })

  test('write-back kinds are allowed under the admin ceiling', async ({ page }) => {
    await overrideCeiling(page, ALLOW_WRITEBACK)
    await openWorkbook(page, URL)
    await assertWritebackAllowed(page)
  })
})
