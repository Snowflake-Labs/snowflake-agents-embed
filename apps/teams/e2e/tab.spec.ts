import { expect, test } from '@playwright/test'
import { AUTH_FILE, edgeHost } from './load-env.js'
import { composer, openTab } from './helpers/teams.js'

test.use({ storageState: AUTH_FILE })
test.setTimeout(240_000)

test('personal tab: SSO, agent list and a streamed answer', async ({ page }) => {
  const appId = process.env.TEAMS_APP_ID
  test.skip(!appId, 'TEAMS_APP_ID is not set (the run is not sideloaded)')
  const host = edgeHost()
  const exchange: number[] = []
  const agents: { status: number; body: string }[] = []
  const runs: { status: number; at: number }[] = []
  page.on('response', async (res) => {
    const u = res.url()
    if (u.includes('/token/exchange')) exchange.push(res.status())
    else if (u.includes('/api/agents') && !u.includes('sample-questions')) agents.push({ status: res.status(), body: (await res.text().catch(() => '')).slice(0, 2000) })
    else if (u.includes('/api/agent/run')) runs.push({ status: res.status(), at: Date.now() })
  })

  const frame = await openTab(page, appId!, host)
  await expect(composer(frame)).toBeVisible({ timeout: 60_000 })
  expect(exchange).toContain(200)
  const defaultFqn = process.env.DEFAULT_AGENT_FQN?.split('.').pop()
  expect(agents.some((a) => a.status === 200 && (!defaultFqn || a.body.toUpperCase().includes(defaultFqn.toUpperCase())))).toBe(true)

  await composer(frame).click({ force: true })
  await page.keyboard.type('What are my top 10 customers by revenue?')
  await page.keyboard.press('Enter')
  await expect.poll(() => runs.some((r) => r.status === 200), { timeout: 90_000 }).toBe(true)
  await expect(frame.getByText(/customer/i).last()).toBeVisible({ timeout: 90_000 })
})
