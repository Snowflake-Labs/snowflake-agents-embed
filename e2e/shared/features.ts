import { expect, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { loadCapabilities } from './capabilities.js'
import { parseCsv } from './csv.js'
import { makeTest } from './fixtures.js'
import type { HostAdapter } from './hosts/types.js'
import { PROMPTS } from './prompts.js'

/** Registers F1-F11 for one host:mode. Structural assertions only; answer quality is the live-judge's job. */
export function defineFeatureSpecs(host: HostAdapter): void {
  const test = makeTest(host)
  const caps = loadCapabilities()
  test.describe.configure({ mode: 'serial', retries: process.env.CI ? 1 : 0, timeout: 180_000 })

  const na = (id: string) => host.notApplicable.includes(id)

  test('F1 chart renders and exports SVG', async ({ chat }) => {
    await chat.newChat()
    const turn = await chat.askAndWait(PROMPTS.chart)
    const chart = turn.locator('.chart-artifact')
    await expect(chart.locator('svg, canvas').first()).toBeVisible({ timeout: 20_000 })
    const box = await chart.locator('svg, canvas').first().boundingBox()
    expect(box?.width ?? 0).toBeGreaterThan(0)
    await chart.getByLabel('Download visualization').click()
    const d = await chat.download(() => chart.getByRole('button', { name: 'Save as SVG' }).click())
    expect(d.suggestedFilename()).toMatch(/\.svg$/)
    const path = await d.path()
    expect(readFileSync(path, 'utf8').trimStart()).toMatch(/^(<\?xml[^>]*>\s*)?<svg/)
  })

  test('F2 table exports a well-formed CSV', async ({ chat }) => {
    await chat.newChat()
    const turn = await chat.askAndWait(PROMPTS.table)
    const table = turn.locator('.table-artifact')
    expect(await table.locator('.tr').count()).toBeGreaterThanOrEqual(2)
    const d = await chat.download(() => table.getByRole('button', { name: 'Download CSV' }).click())
    expect(d.suggestedFilename()).toMatch(/\.csv$/)
    const rows = parseCsv(readFileSync(await d.path(), 'utf8'))
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(rows[0].length).toBeGreaterThanOrEqual(2)
    for (const r of rows) expect(r.length).toBe(rows[0].length)
  })

  test('F3 extended thinking is requested and shown', async ({ chat }) => {
    test.skip(!caps.thinking, 'agent has no thinking')
    await chat.newChat()
    const toggle = chat.ext.locator('.thinking-toggle').first()
    const before = await toggle.getAttribute('aria-pressed')
    const reqPromise = chat.page.waitForRequest((r) => r.url().includes('/api/agent/run') && r.method() === 'POST', { timeout: 60_000 })
    if (before !== 'true') await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await chat.ask(PROMPTS.thinking)
    const body = (await reqPromise).postData() ?? ''
    expect(body).toContain('"orchestrationType":"reasoning"')
    const turn = await chat.waitDone()
    await expect(turn.locator('.thinking-steps')).toBeVisible()
    await chat.expandSteps(turn)
    await toggle.click()
  })

  test('F4 skill runs', async ({ chat }) => {
    if (!caps.skill) {
      test.info().annotations.push({ type: 'cap-skip', description: 'agent has no skill' })
      test.skip(true, 'agent has no skill')
    }
    await chat.newChat()
    await chat.pickSkill(caps.skill!)
    await expect(chat.ext.locator('.composer-menu-badge').first()).toHaveText(/1/)
    await chat.closeMenu()
    const turn = await chat.askAndWait(PROMPTS.skill)
    await chat.expandSteps(turn)
    await expect(turn.locator('li.step[data-tool-type="server_skill"]').first()).toBeVisible()
    // The sandbox streams its tools as bash/read; older agents report code_execution.
    if (caps.codeExecution) await expect(turn.locator('li.step:is([data-tool-type="code_execution"], [data-tool-type="bash"])').first()).toBeVisible()
  })

  test('F5 MCP connector is connected and used', async ({ chat }) => {
    if (!caps.mcp) {
      test.info().annotations.push({ type: 'cap-skip', description: 'agent has no MCP' })
      test.skip(true, 'agent has no MCP')
    }
    await chat.newChat()
    const resp = chat.page.waitForResponse((r) => r.url().includes('/api/mcp/connections'), { timeout: 30_000 }).catch(() => null)
    await chat.openMenu()
    const r = await resp
    if (r) expect(r.ok()).toBeTruthy()
    // The endpoint lists external OAuth connectors only; a Snowflake-managed MCP server has no Connectors entry.
    const servers = r ? ((await r.json().catch(() => ({}))) as { servers?: unknown[] }).servers ?? [] : []
    if (servers.length > 0) await expect(chat.ext.locator('.composer-menu-count').filter({ hasText: /\d/ }).first()).toBeVisible()
    await chat.closeMenu()
    const turn = await chat.askAndWait(PROMPTS.mcp)
    await chat.expandSteps(turn)
    await expect(turn.locator('li.step[data-tool-type*="mcp" i]').first()).toBeVisible()
  })

  test('F6 SQL is shown for a data answer', async ({ chat }) => {
    await chat.newChat()
    await chat.ext.getByRole('button', { name: 'SQL', exact: true }).click().catch(() => {})
    const turn = await chat.askAndWait(PROMPTS.sql)
    await chat.expandSteps(turn)
    const block = turn.locator('.sql-block').first()
    await block.locator('button.sql-toggle').click()
    await expect(block.locator('.sql-content')).toHaveText(/\bselect\b/i)
  })

  test('F7 citations show a popover', async ({ chat }) => {
    await chat.newChat()
    const turn = await chat.askAndWait(PROMPTS.citations)
    const chip = turn.locator('button.citation-chip').first()
    if ((await chip.count()) === 0) {
      test.info().annotations.push({ type: 'cap-skip', description: 'agent returned no citations' })
      test.skip(true, 'agent returned no citations')
    }
    await chip.click()
    await expect(chat.ext.locator('.citation-popover[role=tooltip]').first()).toBeVisible()
  })

  test('F8 feedback is accepted', async ({ chat }) => {
    await chat.newChat()
    const turn = await chat.askAndWait(PROMPTS.table)
    const good = turn.getByRole('button', { name: 'Good response' })
    await good.click()
    await expect(chat.ext.locator('.feedback-thanks').or(chat.ext.getByRole('textbox', { name: /feedback|comment/i })).first()).toBeVisible({ timeout: 15_000 })
  })

  test('F9 history lists the conversation', async ({ chat }) => {
    if (na('F9')) {
      test.info().annotations.push({ type: 'na-skip', description: 'no per-user history in this mode' })
      test.skip(true, 'no per-user history in this mode')
    }
    // Narrow hosts collapse the sidebar behind a History button; wide ones (Slack SPA) show the list inline.
    const open = chat.ext.getByRole('button', { name: 'History' })
    if (await open.isVisible()) await open.click()
    await expect(chat.ext.locator('.history-item, [class*="history"] li').first()).toBeVisible({ timeout: 20_000 })
    await chat.newChat()
  })

  test('F10 editing a turn forks the conversation', async ({ chat }) => {
    await chat.newChat()
    await chat.askAndWait(PROMPTS.table)
    const user: Locator = chat.ext.locator('.turn-user').last()
    await user.hover()
    await user.locator('.edit-message-btn').click()
    const editor = chat.ext.locator('.turn-user').last().locator('textarea, [contenteditable="true"]').first()
    await editor.fill(PROMPTS.edited)
    await chat.ext.getByRole('button', { name: /send|save|resend/i }).last().click()
    await chat.waitDone()
    await expect(chat.ext.locator('.fork-switcher').first()).toBeVisible({ timeout: 20_000 })
  })

  test('F11 a remote image renders as a link and is never fetched', async ({ chat }) => {
    // MarkdownMessage turns off-origin images into links so agent markdown cannot exfiltrate data with a zero-click fetch.
    const fetched: string[] = []
    const onRequest = (r: { url(): string }) => {
      if (r.url().startsWith('https://example.com/')) fetched.push(r.url())
    }
    chat.page.context().on('request', onRequest)
    try {
      await chat.newChat()
      const turn = await chat.askAndWait(PROMPTS.remoteImage)
      const link = turn.locator('a.md-image-link[href="https://example.com/e2e-remote-image.png"]')
      expect(await turn.locator('img[src^="https://example.com"]').count()).toBe(0)
      if ((await link.count()) === 0) {
        test.info().annotations.push({ type: 'cap-skip', description: 'agent did not echo the image markdown' })
        test.skip(true, 'agent did not echo the image markdown')
      }
      await expect(link.first()).toHaveAttribute('rel', /noopener/)
      expect(fetched).toEqual([])
    } finally {
      chat.page.context().off('request', onRequest)
    }
  })
}
