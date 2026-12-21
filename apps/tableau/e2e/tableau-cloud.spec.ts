import { test, expect } from '@playwright/test'
import { cloudUrl, loadRepoEnv } from './load-env.js'
import { overrideCeiling } from './helpers/agentMock.js'
import {
  ask,
  assertWritebackAllowed,
  composer,
  expectAssistantReply,
  newChat,
  openConfigure,
  openOverview,
} from './helpers/extension.js'

loadRepoEnv()

const URL = cloudUrl()
const ALLOW_WRITEBACK = {
  allowWriteback: true,
  writebackKinds: ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'],
}

test.describe('Tableau Cloud extension', () => {
  test('shell loads in the Worker iframe', async ({ page }) => {
    const ext = await openOverview(page, URL)
    await expect(composer(ext).first()).toBeVisible({ timeout: 60_000 })
    await expect(ext.getByText(/good morning|good afternoon|good evening|ask anything/i).first()).toBeVisible()
    await expect(ext.getByText(/SUPERSTORE|agent|Select agent/i).first()).toBeVisible()
    await expect(ext.getByText(/Could not connect:/i)).toHaveCount(0)
  })

  test('new chat asks a dashboard question and gets an assistant reply', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openOverview(page, URL)
    await newChat(ext)
    await ask(page, ext, 'What is the profit ratio on this view?')
    await expect(ext.getByText(/Could not connect:|session expired/i)).toHaveCount(0)
    await expectAssistantReply(ext, /profit|ratio|%|\d/)
  })

  test('dashboard filter is visible to the agent as context', async ({ page }) => {
    test.setTimeout(180_000)
    const ext = await openOverview(page, URL)
    await newChat(ext)
    await ask(page, ext, 'What filters are applied on this dashboard?')
    await expectAssistantReply(ext, /filter|region|date|all|applied|none/i)
  })

  test('configure dialog shows context, write-back kinds, and persists a toggle', async ({ page }) => {
    await overrideCeiling(page, ALLOW_WRITEBACK)
    await openOverview(page, URL)
    const { target: dlg, fromTableau } = await openConfigure(page)
    await expect(dlg.getByRole('heading', { name: /Configure Snowflake Agents/i })).toBeVisible({ timeout: 20_000 })
    await expect(dlg.getByText(/^Context$/)).toBeVisible()
    await expect(dlg.getByText(/^Write-back$/)).toBeVisible()
    await expect(dlg.getByText(/locked by the admin ceiling/i)).toHaveCount(0)
    await expect(dlg.getByRole('checkbox', { name: /Apply filter/i })).toBeEnabled()
    await dlg.getByText('Selections').click()
    if (fromTableau) {
      await dlg.getByRole('button', { name: 'Save' }).click()
      await openOverview(page, URL)
      const { target: again } = await openConfigure(page)
      await expect(again.getByRole('heading', { name: /Configure Snowflake Agents/i })).toBeVisible()
      const box = again.locator('label', { hasText: 'Selections' }).locator('input[type="checkbox"]')
      if (await box.count()) await expect(box).toBeChecked()
    }
  })

  test('write-back kinds are selectable under the admin ceiling', async ({ page }) => {
    await overrideCeiling(page, ALLOW_WRITEBACK)
    await openOverview(page, URL)
    await assertWritebackAllowed(page)
    const { target: dlg } = await openConfigure(page)
    await expect(dlg.getByRole('checkbox', { name: /Apply filter/i })).toBeEnabled()
    await expect(dlg.getByRole('checkbox', { name: /Clear filter/i })).toBeEnabled()
    await expect(dlg.getByRole('checkbox', { name: /Change parameter/i })).toBeEnabled()
    await expect(dlg.getByRole('checkbox', { name: /Select marks/i })).toBeEnabled()
    await dlg.getByRole('checkbox', { name: /Apply filter/i }).check()
    await expect(dlg.getByRole('checkbox', { name: /Apply filter/i })).toBeChecked()
  })
})
