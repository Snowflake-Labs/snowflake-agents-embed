// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// FIT checks shared by /session/forge and /api/jira/events, with the HTTP answer for each failure.
import { json, misconfigured, type JiraEdgeEnv } from './env'
import { fitSettings, verifyForgeFit, type FitFailure, type ForgeInvocation } from './forge-fit'

export function bearerOf(request: Request): string | null {
  const m = /^Bearer ([\w.-]+)$/.exec(request.headers.get('Authorization') ?? '')
  return m ? m[1] : null
}

export async function verifiedFit(
  token: string | null,
  env: JiraEdgeEnv,
  replayCheck: boolean,
): Promise<ForgeInvocation | FitFailure | 'misconfigured'> {
  const settings = fitSettings(env)
  if (!settings) return 'misconfigured'
  if (!token) return 'invalid'
  const verdict = await verifyForgeFit(token, settings, { replayCheck })
  return verdict.ok ? verdict.invocation : verdict.reason
}

export function fitFailure(reason: FitFailure | 'misconfigured'): Response {
  switch (reason) {
    case 'misconfigured':
      return misconfigured('Forge app settings (JIRA_FORGE_APP_ARI, JIRA_ALLOWED_INSTALLATIONS)')
    case 'unavailable':
      return json({ error: 'Temporarily unavailable' }, 503, { 'Retry-After': '5' })
    case 'forbidden':
      return json({ error: 'Forbidden' }, 403)
    default:
      return json({ error: 'Unauthorized' }, 401)
  }
}
