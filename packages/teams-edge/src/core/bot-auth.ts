// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Authenticates a Bot Framework call to /api/bot/messages and, with bot links on, resolves the
// sender's Snowflake token (or a link code to sign in).
//
// The Bot Framework sends its own JWT in Authorization. SPCS ingress needs the PAT there, so the
// original travels as X-Bot-Auth and the server's bot route restores it before the BF adapter
// validates it.
import type { ApiAuthResult } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { logSafeError } from '@snowflake-agents-embed/cortex-server/http/log-safe-error'
import {
  getLinkedToken,
  linkKey,
  mintLinkCode,
  verifyBotRequest,
  type BotIdentity,
  type BotLinkEnv,
} from './bot-link'

export const BOT_ENDPOINT = '/api/bot/messages'
const MAX_BOT_BODY_BYTES = 1_000_000

export async function authenticateBot(
  request: Request,
  env: BotLinkEnv,
  rt: EdgeRuntime,
): Promise<ApiAuthResult | Response> {
  // Bot Framework calls carry no Origin; the container fully verifies the JWT.
  const authorization = request.headers.get('Authorization') ?? ''
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]*$/.test(authorization)) {
    console.error('bot request rejected: missing or malformed Bearer token')
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  let userToken: string | undefined
  let linkCode: string | undefined
  let botIdentity: BotIdentity | undefined
  let body: string | undefined

  const kv = env.BOT_LINKS
  const linking = Boolean(kv && env.BOT_LINK_SECRET && env.BOT_APP_ID)
  if (linking || rt.requireBotVerify) {
    if (!env.BOT_APP_ID) {
      console.error('Edge misconfigured: BOT_APP_ID is required to verify bot requests')
      return Response.json({ error: 'Proxy misconfigured' }, { status: 500 })
    }
    try {
      body = await readTextCapped(request, MAX_BOT_BODY_BYTES)
    } catch (err) {
      if (err instanceof BodyTooLargeError) return Response.json({ error: 'Payload too large' }, { status: 413 })
      throw err
    }
    let activity: unknown
    try {
      activity = JSON.parse(body)
    } catch {
      return Response.json({ error: 'Bad request' }, { status: 400 })
    }
    // Only the edge-verified identity is used: the activity body alone is attacker-controlled.
    botIdentity = (await verifyBotRequest(authorization, env.BOT_APP_ID, activity)) ?? undefined
    if (!botIdentity) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }
  if (kv && env.BOT_LINK_SECRET && botIdentity && linking) {
    const { AZURE_TENANT_ID, OBO_CLIENT_ID, OBO_CLIENT_SECRET, SNOWFLAKE_SCOPE } = env
    if (!AZURE_TENANT_ID || !OBO_CLIENT_ID || !OBO_CLIENT_SECRET || !SNOWFLAKE_SCOPE) {
      console.error('Edge misconfigured for bot links')
      return Response.json({ error: 'Proxy misconfigured' }, { status: 500 })
    }
    try {
      const linked = await getLinkedToken(kv, botIdentity.tid, botIdentity.oid, env.BOT_LINK_SECRET, {
        AZURE_TENANT_ID,
        OBO_CLIENT_ID,
        OBO_CLIENT_SECRET,
        SNOWFLAKE_SCOPE,
      })
      if (linked.linked) userToken = linked.token
      else linkCode = await mintLinkCode(botIdentity.tid, botIdentity.oid, env.BOT_LINK_SECRET)
    } catch (err) {
      logSafeError('Bot link refresh failed', err)
      return Response.json({ error: 'Token refresh unavailable' }, { status: 503, headers: { 'Retry-After': '5' } })
    }
  }

  const extraHeaders: Record<string, string> = { 'X-Bot-Auth': authorization }
  if (linkCode) extraHeaders['X-Link-Code'] = linkCode
  const identity = botIdentity
  return {
    userToken,
    extraHeaders,
    body,
    // The server asks for an unlink ("sign out") with a response header; it is internal only.
    onUpstream: async (raw) => {
      if (raw.headers.has('X-Unlink') && identity && env.BOT_LINKS) {
        await env.BOT_LINKS.delete(linkKey(identity.tid, identity.oid))
      }
    },
  }
}
