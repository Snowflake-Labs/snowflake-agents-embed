import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter'

type Status = 'PASS' | 'FAIL' | 'FLAKY' | 'SKIP(cap)' | 'SKIP(n/a)' | 'SKIP'

/** Writes results/scorecard.<host>.<mode>.json: feature id -> status, from tests titled "F<n> ...". */
export default class ScorecardReporter implements Reporter {
  private rows = new Map<string, Status>()

  onTestEnd(test: TestCase, result: TestResult): void {
    const m = /^(F\d+|B\d+)\b/.exec(test.title)
    if (!m) return
    let status: Status
    if (result.status === 'skipped') {
      const reason = test.annotations.find((a) => a.type === 'cap-skip' || a.type === 'na-skip')?.type
      status = reason === 'cap-skip' ? 'SKIP(cap)' : reason === 'na-skip' ? 'SKIP(n/a)' : 'SKIP'
    } else if (result.status === 'passed') status = result.retry > 0 ? 'FLAKY' : 'PASS'
    else if (result.status === 'failed' || result.status === 'timedOut') status = 'FAIL'
    else return
    const prev = this.rows.get(m[1])
    if (prev === 'FAIL' && status !== 'FAIL') return
    this.rows.set(m[1], status)
  }

  onEnd(_result: FullResult): void {
    if (this.rows.size === 0) return
    const host = process.env.E2E_HOST ?? 'host'
    const mode = process.env.E2E_MODE ?? 'mode'
    const dir = resolve(process.cwd(), 'e2e/results')
    mkdirSync(dir, { recursive: true })
    writeFileSync(resolve(dir, `scorecard.${host}.${mode}.json`), JSON.stringify({ host, mode, features: Object.fromEntries(this.rows) }, null, 2))
  }
}
