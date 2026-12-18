import { test, expect } from '@playwright/test'
import { e2eAuthMode, liveSkipReason, loadRepoEnv } from '../load-env.js'
import { frameFetch } from '../helpers/edgeProbe.js'
import { ask, composer, expectAssistantReply, newChat, openWorkbook } from '../helpers/extension.js'

loadRepoEnv()

const mode = e2eAuthMode()
const service = mode === 'keypair-service' || mode === 'pat'

test.describe('service identity', { tag: ['@auth-keypair-service', '@auth-pat'] }, () => {
  test.skip(!service, `E2E_AUTH_MODE=${mode ?? 'unset'} is not a service mode`)
  test.beforeEach(() => {
    const why = liveSkipReason()
    test.skip(Boolean(why), why ?? '')
  })

  test('S1 composer is enabled with no OAuth traffic', async ({ page }) => {
    const oauth: string[] = []
    page.on('request', (req) => {
      if (req.url().includes('/oauth/')) oauth.push(req.url())
    })
    const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
    await expect(ext.locator('.auth-error')).toHaveCount(0)
    await expect(composer(ext).first()).toBeEnabled({ timeout: 60_000 })
    expect(oauth).toEqual([])
  })

  test('S2 with a valid edge session, a client X-Agents-Session is replaced by the edge', async ({ page }) => {
    const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
    const res = await frameFetch(page, ext, '/api/agents', {
      withSession: true,
      headers: { 'X-Agents-Session': 'definitely-not-the-shared-secret' },
    })
    expect(res.status).toBe(200)
  })

  test('S3 with a valid edge session, a client X-User-Access-Token is dropped in pat mode', async ({ page }) => {
    test.skip(mode !== 'pat', 'S3 is pat only')
    const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig'
    const res = await frameFetch(page, ext, '/api/agents', { withSession: true, headers: { 'X-User-Access-Token': jwt } })
    expect(res.status).toBe(200)
  })

  test('S5 a forged X-Edge-Session is 401', async ({ page }) => {
    const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
    const res = await frameFetch(page, ext, '/api/agents', { headers: { 'X-Edge-Session': 'forged.session.value' } })
    expect(res.status).toBe(401)
  })

  test('S4 keypair-service returns a real reply with no 401', async ({ page }) => {
    test.skip(mode !== 'keypair-service', 'S4 is keypair-service only')
    test.setTimeout(180_000)
    const statuses: number[] = []
    page.on('response', (res) => {
      if (res.url().includes('/api/agent/run')) statuses.push(res.status())
    })
    const ext = await openWorkbook(page, undefined, { injectOauthSid: false })
    await newChat(ext)
    await ask(page, ext, 'Which columns does this workbook have?')
    await expectAssistantReply(ext, /region|category|sales|\d/i)
    expect(statuses.some((s) => s === 401)).toBe(false)
  })
})
