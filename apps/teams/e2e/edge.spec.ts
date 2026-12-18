import { expect, test } from '@playwright/test'
import { edgeHost } from './load-env.js'

const host = edgeHost()
const base = `https://${host}`
const origin = { Origin: base, 'Content-Type': 'application/json' }

// The edge can answer unevenly for a while after a fresh Worker or secret put, so each check retries.
async function status(fn: () => Promise<number>, want: number): Promise<number> {
  let got = 0
  for (let i = 0; i < 6; i++) {
    got = await fn()
    if (got === want) return got
    await new Promise((r) => setTimeout(r, 5_000))
  }
  return got
}

test('GET / serves the tab', async ({ request }) => {
  expect(await status(async () => (await request.get(`${base}/`)).status(), 200)).toBe(200)
})

test('POST /token/exchange with an empty body is rejected', async ({ request }) => {
  const got = await status(async () => (await request.post(`${base}/token/exchange`, { headers: origin, data: {} })).status(), 400)
  expect(got).toBe(400)
})

test('/api/* without an edge session is 401', async ({ request }) => {
  const got = await status(
    async () => (await request.post(`${base}/api/generate-title`, { headers: origin, data: { firstMessage: 'x' } })).status(),
    401,
  )
  expect(got).toBe(401)
})

test('/api/* from a foreign origin is refused', async ({ request }) => {
  const res = await request.post(`${base}/api/generate-title`, {
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    data: { firstMessage: 'x' },
  })
  expect([401, 403]).toContain(res.status())
})

test('the bot route rejects a junk bearer token', async ({ request }) => {
  const got = await status(
    async () =>
      (await request.post(`${base}/api/bot/messages`, {
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aaa.bbb.ccc' },
        data: {},
      })).status(),
    401,
  )
  expect(got).toBe(401)
})

test('/api/token is not routable', async ({ request }) => {
  const res = await request.get(`${base}/api/token`, { headers: { Origin: base } })
  expect(res.status()).toBe(404)
})
