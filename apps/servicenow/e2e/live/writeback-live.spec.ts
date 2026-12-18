import { expect, test } from '@playwright/test'
import { actionMarkdown } from '../harness/sse.js'
import { ALL_KINDS, ask, confirmLast, openBridge, scriptReply, waitDone } from './chat.js'
import { createIncident, deleteRecord, getRecord, journal, query } from './instance.js'

// Every write-back kind end to end on the PDI: a scripted fence (fixed agent reply at the edge) drives the
// real SPA → bridge page → Scripted REST → GlideRecordSecure path, then the Table API checks the record.
// Needs the instance ceiling from deploy-sn.sh --e2e-users: allow_writeback=true, every kind,
// updatable_fields {"incident":["priority"]}, create_tables incident_task.
let sysId = ''
const created: string[] = []

test.beforeAll(async () => { sysId = await createIncident(`Snowflake Agents write-back e2e ${Date.now()}`) })
test.afterAll(async () => {
  for (const id of created) await deleteRecord('incident_task', id)
  if (sysId) await deleteRecord('incident', sysId)
})

const open = (page: import('@playwright/test').Page) =>
  openBridge(page, { table: 'incident', sys_id: sysId, fields: 'short_description,priority', kinds: ALL_KINDS, updatable: 'urgency', create: 'incident_task' })

test.describe('@live write-back', () => {
  test('@live addWorkNote and addComment write journal entries after Confirm', async ({ page }) => {
    const note = `e2e work note ${Date.now()}`
    await scriptReply(page, actionMarkdown({ action: 'addWorkNote', text: note }))
    const app = await open(page)
    await ask(page, app, 'log a work note')
    await waitDone(app, 30_000)
    expect(await confirmLast(app)).toMatch(/Work note added to INC/)
    await expect.poll(() => journal(sysId, 'work_notes'), { timeout: 20_000 }).toContain(note)

    const comment = `e2e comment ${Date.now()}`
    await page.unroute('**/api/agent/run')
    await scriptReply(page, actionMarkdown({ action: 'addComment', text: comment }))
    await ask(page, app, 'tell the caller')
    await waitDone(app, 30_000)
    expect(await confirmLast(app)).toMatch(/Comment added to INC/)
    await expect.poll(() => journal(sysId, 'comments'), { timeout: 20_000 }).toContain(comment)
  })

  // urgency, not priority: on ITSM incidents priority is calculated from impact and urgency, so a direct write is overridden.
  test('@live updateField sets urgency', async ({ page }) => {
    await scriptReply(page, actionMarkdown({ action: 'updateField', field: 'urgency', value: '1' }))
    const app = await open(page)
    await ask(page, app, 'raise the urgency')
    await waitDone(app, 30_000)
    expect(await confirmLast(app)).toMatch(/Set urgency/)
    await expect.poll(async () => (await getRecord('incident', sysId, ['urgency'])).urgency, { timeout: 20_000 }).toBe('1')
  })

  test('@live createRecord adds an incident_task under the incident', async ({ page }) => {
    const desc = `e2e task ${Date.now()}`
    await scriptReply(page, actionMarkdown({ action: 'createRecord', table: 'incident_task', fields: { short_description: desc } }))
    const app = await open(page)
    await ask(page, app, 'create a follow-up task')
    await waitDone(app, 30_000)
    expect(await confirmLast(app)).toMatch(/Created .* in incident_task/)
    const rows = await query('incident_task', `short_description=${desc}`, ['sys_id', 'incident'])
    expect(rows).toHaveLength(1)
    created.push(rows[0].sys_id)
    expect(rows[0].incident).toContain(sysId)
  })

  test('@live openRecord and openList navigate the top window', async ({ page }) => {
    await scriptReply(page, actionMarkdown({ action: 'openRecord', table: 'incident', sysId }))
    const app = await open(page)
    await ask(page, app, 'open this incident')
    await page.waitForURL((u) => u.pathname === `/now/sow/record/incident/${sysId}`, { timeout: 30_000 })

    await page.unroute('**/api/agent/run')
    await scriptReply(page, actionMarkdown({ action: 'openList', table: 'incident', query: 'active=true' }))
    const again = await open(page)
    await ask(page, again, 'show active incidents')
    await page.waitForURL((u) => decodeURIComponent(u.pathname).includes('incident_list.do'), { timeout: 30_000 })
  })

  test('@live openUrl opens https in a new tab after Confirm and refuses http', async ({ page, context }) => {
    await scriptReply(page, actionMarkdown({ action: 'openUrl', url: 'https://www.servicenow.com/' }))
    const app = await open(page)
    await ask(page, app, 'open the vendor site')
    await waitDone(app, 30_000)
    const popup = context.waitForEvent('page', { timeout: 30_000 })
    await app.locator('.writeback-action-chip').last().getByRole('button', { name: 'Confirm' }).click()
    expect(new URL((await popup).url()).hostname).toBe('www.servicenow.com')

    await page.unroute('**/api/agent/run')
    await scriptReply(page, actionMarkdown({ action: 'openUrl', url: 'http://example.com/' }))
    await ask(page, app, 'open the insecure site')
    await waitDone(app, 30_000)
    await expect(app.locator('.writeback-action-error').last()).toContainText('https')
  })
})
