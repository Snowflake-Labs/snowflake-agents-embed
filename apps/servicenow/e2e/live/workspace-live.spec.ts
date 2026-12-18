import { expect, test } from '@playwright/test'
import { PROMPTS } from '../../../../e2e/shared/prompts.js'
import { ask, openBridge, waitDone } from './chat.js'
import { e2eIncident, getRecord } from './instance.js'

// The deployed bridge page on a real incident with the real agent. Read-only: asks, never writes.
// Run: npx playwright test --config apps/servicenow/e2e/playwright.config.ts --project=setup --project=live
test.describe('@live workspace bridge page', () => {
  test('@live the record context reaches the agent and it answers', async ({ page }) => {
    const sysId = await e2eIncident()
    const { number } = await getRecord('incident', sysId, ['number'])
    const app = await openBridge(page, { table: 'incident', sys_id: sysId, fields: 'short_description,priority', surface_name: 'Service Operations Workspace' })
    const req = await ask(page, app, 'In one sentence, which incident am I looking at and what is it about?')
    const body = req.postData() ?? ''
    expect(body).toContain('[ServiceNow context]')
    expect(body).toContain(`Number: ${number}`)
    expect(body).toContain('short_description: Snowflake Agents e2e')
    const turn = await waitDone(app)
    await expect(turn).not.toHaveText('')
  })

  test('@live a chart and a table render from the agent', async ({ page }) => {
    const app = await openBridge(page, { table: 'incident', sys_id: await e2eIncident() })
    await ask(page, app, PROMPTS.chart)
    const chart = (await waitDone(app)).locator('.chart-artifact svg, .chart-artifact canvas').first()
    await expect(chart).toBeVisible({ timeout: 20_000 })
    await ask(page, app, PROMPTS.table)
    expect(await (await waitDone(app)).locator('.table-artifact .tr').count()).toBeGreaterThanOrEqual(2)
  })

  test('@live citations render when the agent has a search tool', async ({ page }) => {
    const app = await openBridge(page, { table: 'incident', sys_id: await e2eIncident() })
    await ask(page, app, PROMPTS.citations)
    const turn = await waitDone(app)
    const cites = turn.locator('.citation, [data-citation], .citation-pill')
    if ((await cites.count()) === 0) {
      test.info().annotations.push({ type: 'cap-skip', description: 'agent returned no citations' })
      test.skip(true, 'agent returned no citations')
    }
    await expect(cites.first()).toBeVisible()
  })
})
