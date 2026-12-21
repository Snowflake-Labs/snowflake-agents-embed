import { describe, expect, it } from 'vitest'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'
import { buildClientAssertionJwt } from '@snowflake-agents-embed/cortex-server/auth/oauth-pkce'
import { tokenEndpoint } from '@snowflake-agents-embed/cortex-server/auth/oauth-routes'

loadDotEnv({ appDir: 'apps/tableau' })

const live = process.env.LIVE_SNOWFLAKE === '1'
const seeded = Boolean(
  process.env.OAUTH_CLIENT_ID &&
    process.env.OAUTH_CLIENT_PRIVATE_KEY &&
    process.env.OAUTH_REFRESH_TOKEN &&
    process.env.SNOWFLAKE_ACCOUNT,
)

describe.skipIf(!live || !seeded)('live Snowflake OAuth broker', () => {
  it('refreshes against the real security integration when LIVE_SNOWFLAKE=1', async () => {
    const account = (process.env.SNOWFLAKE_ACCOUNT ?? '').replace(/_/g, '-')
    const clientId = process.env.OAUTH_CLIENT_ID!
    const pem = process.env.OAUTH_CLIENT_PRIVATE_KEY!.replace(/\\n/g, '\n')
    const endpoint = tokenEndpoint(account)
    const assertion = await buildClientAssertionJwt(clientId, pem, endpoint)
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: process.env.OAUTH_REFRESH_TOKEN!,
      client_id: clientId,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertion,
    })
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
    expect(res.ok, `token refresh ${res.status}`).toBe(true)
    const json = (await res.json()) as { access_token?: string }
    expect(json.access_token).toBeTruthy()
  }, 60_000)
})
