// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The OAuth broker's sign-in completion code (cortex-server auth/oauth-routes): the callback page
// posts it to the window that opened the popup, and /oauth/poll makes the sign-in usable only when
// the sid and this code arrive together. Edges pass it through from /session/oauth unchanged.

const COMPLETION_CODE = /^[A-Za-z0-9_-]{32,128}$/

/** The completion page's static script. Public and credential-free; a browser loads it with no Origin. */
export const OAUTH_COMPLETE_SCRIPT_PATH = '/oauth/complete.js'

export function isCompletionScriptRequest(method: string, pathname: string): boolean {
  return (method === 'GET' || method === 'HEAD') && pathname === OAUTH_COMPLETE_SCRIPT_PATH
}

/** True for an absent code or a well-formed one; anything else is a bad request. */
export function isCompletionCode(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && COMPLETION_CODE.test(value))
}
