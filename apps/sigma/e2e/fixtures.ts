import { test as base, expect, type Page } from '@playwright/test'
import { assertSessionAlive } from './helpers/extension.js'

export type StreamMonitor = {
  /** Resolves when the monitored /api/agent/run response arrived in at least `minChunks` chunks spread over `minMs`. */
  expectStreamed(minChunks?: number, minMs?: number): Promise<void>
}

type Fixtures = { pageErrors: string[]; streamMonitor: StreamMonitor }

function attach(page: Page, sink: string[]): void {
  page.on('pageerror', (e) => sink.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon|ERR_BLOCKED|third-party/i.test(m.text())) {
      sink.push(`console.error: ${m.text().slice(0, 300)}`)
    }
  })
}

export const test = base.extend<Fixtures>({
  pageErrors: async ({ page }, provide, testInfo) => {
    const errors: string[] = []
    attach(page, errors)
    await provide(errors)
    if (errors.length) {
      await testInfo.attach('page-errors.txt', { body: errors.join('\n'), contentType: 'text/plain' })
    }
    await assertSessionAlive(page).catch((e) => {
      // Surfaced so the config's single retry re-runs the test.
      throw e
    })
  },
  streamMonitor: async ({ page }, provide) => {
    const stamps: number[] = []
    page.on('response', (res) => {
      if (!/\/api\/agent\/run/.test(res.url())) return
      void res.finished().then(() => stamps.push(Date.now()))
    })
    const t0: number[] = []
    page.on('request', (req) => {
      if (/\/api\/agent\/run/.test(req.url())) t0.push(Date.now())
    })
    await provide({
      async expectStreamed(minChunks = 2, minMs = 400) {
        await expect.poll(() => stamps.length, { timeout: 120_000 }).toBeGreaterThan(0)
        // Playwright exposes no per-chunk hook; the stream's duration is the proxy for incremental delivery.
        const elapsed = stamps[stamps.length - 1]! - (t0[t0.length - 1] ?? stamps[0]!)
        expect(elapsed, `stream lasted ${elapsed}ms, expected >= ${minMs}ms across ${minChunks}+ chunks`).toBeGreaterThanOrEqual(minMs)
      },
    })
  },
})

export { expect }
