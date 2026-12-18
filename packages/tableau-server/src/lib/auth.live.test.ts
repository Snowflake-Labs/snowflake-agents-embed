import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'
import {
  snowflakeBase,
  snowflakeHeaders,
  signSnowflakeKeyPairJwt,
  type SnowflakeCredential,
} from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import { listAgentsForUser } from '@snowflake-agents-embed/cortex-server/snowflake/list-agents'
import { buildAgentRunUrl, parseAgentRef } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'

loadDotEnv({ appDir: 'apps/tableau' })

const live = process.env.LIVE_SNOWFLAKE === '1'

function hyphenAccount(raw: string): string {
  return raw.replace(/_/g, '-')
}

function patCred(): SnowflakeCredential | null {
  const token = process.env.SNOWFLAKE_PAT
  if (!token) return null
  return { token, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
}

function privateKeyPem(): { user: string; pem: string } | null {
  const inline = process.env.SNOWFLAKE_PRIVATE_KEY
  const file = process.env.SNOWFLAKE_PRIVATE_KEY_FILE
  const user = process.env.SNOWFLAKE_KEYPAIR_USER || process.env.SNOWFLAKE_USER
  if (!user) return null
  if (inline) return { user, pem: inline.replace(/\\n/g, '\n') }
  if (file && existsSync(file)) return { user, pem: readFileSync(file, 'utf8') }
  return null
}

async function readSsePrefix(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const { done, value } = await reader.read()
    if (value) buf += decoder.decode(value, { stream: true })
    if (buf.includes('\n\n') || buf.includes('event:')) break
    if (done) break
  }
  await reader.cancel().catch(() => undefined)
  return buf
}

describe.skipIf(!live)('live key-pair Cortex calls', () => {
  it('lists agents, runs SSE, and writes a thread when LIVE_SNOWFLAKE=1', async () => {
    const account = hyphenAccount(process.env.SNOWFLAKE_ACCOUNT ?? '')
    expect(account, 'SNOWFLAKE_ACCOUNT').toBeTruthy()
    const jwtAccount = (process.env.SNOWFLAKE_JWT_ACCOUNT ?? account).toUpperCase()
    const fqn = process.env.DEFAULT_AGENT_FQN ?? ''
    expect(fqn, 'DEFAULT_AGENT_FQN').toBeTruthy()

    const key = privateKeyPem()
    const pat = patCred()
    const candidates: SnowflakeCredential[] = []
    if (key) {
      candidates.push({
        token: await signSnowflakeKeyPairJwt({
          account: jwtAccount,
          user: key.user,
          privateKeyPem: key.pem,
        }),
        tokenType: 'KEYPAIR_JWT',
      })
    }
    if (pat) candidates.push(pat)
    expect(candidates.length, 'Need SNOWFLAKE_PAT or SNOWFLAKE_PRIVATE_KEY[_FILE]').toBeGreaterThan(0)

    async function sqlOk(cred: SnowflakeCredential): Promise<number> {
      const res = await fetch(`${snowflakeBase(account)}/api/v2/statements`, {
        method: 'POST',
        headers: snowflakeHeaders(cred),
        body: JSON.stringify({ statement: 'SELECT 1', timeout: 30 }),
      })
      return res.status
    }

    let cred: SnowflakeCredential | undefined
    const statuses: number[] = []
    for (const c of candidates) {
      const status = await sqlOk(c)
      statuses.push(status)
      if (status === 200) {
        cred = c
        break
      }
    }
    expect(cred, `no credential accepted (HTTP ${statuses.join(',')})`).toBeTruthy()

    const agents = await listAgentsForUser(account, cred!)
    expect(agents.length).toBeGreaterThan(0)
    expect(agents.some((a) => a.fqn.toUpperCase() === fqn.toUpperCase())).toBe(true)

    const runUrl = buildAgentRunUrl(account, parseAgentRef(fqn))
    const runRes = await fetch(runUrl, {
      method: 'POST',
      headers: snowflakeHeaders(cred, 'text/event-stream'),
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with the single word ping.' }] }],
        stream: true,
      }),
    })
    expect(runRes.ok, `agent run ${runRes.status}`).toBe(true)
    const sse = await readSsePrefix(runRes)
    expect(sse.length).toBeGreaterThan(0)

    const threadsUrl = `${snowflakeBase(account)}/api/v2/cortex/threads`
    const threadRes = await fetch(threadsUrl, {
      method: 'POST',
      headers: snowflakeHeaders(cred),
      body: JSON.stringify({
        origin_application: 'agents_tableau',
        metadata: { title: 'tableau-live-test' },
      }),
    })
    expect(threadRes.ok, `threads ${threadRes.status}`).toBe(true)
    const created = (await threadRes.json()) as { thread_id?: unknown; id?: unknown }
    expect(created.thread_id ?? created.id).toBeTruthy()
  }, 120_000)
})
