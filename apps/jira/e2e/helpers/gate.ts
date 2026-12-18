/**
 * Skip a live spec with its reason, or, with JIRA_E2E_REQUIRE=1 (the live workflows), fail instead so a
 * missing key or an expired session cannot pass a scheduled run silently.
 */
import { test } from '@playwright/test'

export const liveRequired = (): boolean => process.env.JIRA_E2E_REQUIRE === '1'

export function skipOrFail(reason: string | undefined): void {
  if (!reason) return
  if (liveRequired()) throw new Error(`${reason} (JIRA_E2E_REQUIRE=1)`)
  test.skip(true, reason)
}
