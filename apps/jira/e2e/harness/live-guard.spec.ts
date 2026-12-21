/** G1-G5: the live tiers' hard guard (helpers/site.ts), checked on every PR. No network. */
import { expect, test } from '@playwright/test'
import { assertKey, assertSafeSite, guardRequest, guardedFetch, keysInBody, keysInPath, prefixFor, runProjectKey } from '../helpers/site.js'

const KEYS = ['JIRA_E2E_SITE', 'JIRA_E2E_JSM_SITE', 'JIRA_E2E_PROJECT_PREFIX', 'JIRA_E2E_JSM_PREFIX', 'JIRA_USERNAME', 'JIRA_API_TOKEN']
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
const withEnv = (env: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v
}
const SANDBOX = 'https://e2e-sandbox.atlassian.net'
const JSM = 'https://e2e-jsm.atlassian.net'

test.beforeEach(() => withEnv(Object.fromEntries(KEYS.map((k) => [k, undefined]))))
test.afterEach(() => withEnv(saved))

test('G1 the software site is a bare *.atlassian.net sandbox; the JSM site any bare *.atlassian.net', () => {
  for (const ok of ['e2e-sandbox.atlassian.net', 'https://e2e-sandbox.atlassian.net', 'https://e2e-sandbox.atlassian.net/']) {
    withEnv({ JIRA_E2E_SITE: ok })
    expect(assertSafeSite().origin).toBe(SANDBOX)
    expect(assertSafeSite('jsm').origin, 'falls back to JIRA_E2E_SITE').toBe(SANDBOX)
  }
  for (const bad of ['', 'jira.example.com', 'atlassian.net', 'evil.com/.atlassian.net', 'sandbox.atlassian.net.evil.com', 'http://x-sandbox.atlassian.net', 'user@x-sandbox.atlassian.net', 'x-sandbox.atlassian.net/path', 'prod.atlassian.net']) {
    withEnv({ JIRA_E2E_SITE: bad })
    expect(() => assertSafeSite(), bad).toThrow(/refusing/)
  }
  withEnv({ JIRA_E2E_SITE: 'e2e-sandbox.atlassian.net', JIRA_E2E_JSM_SITE: 'e2e-jsm.atlassian.net' })
  expect(assertSafeSite('jsm').origin).toBe(JSM)
  expect(assertSafeSite().origin).toBe(SANDBOX)
  withEnv({ JIRA_E2E_JSM_SITE: 'jsm.example.com' })
  expect(() => assertSafeSite('jsm')).toThrow(/JIRA_E2E_JSM_SITE/)
})

test('G2 keys: SFAGT only for software, SFJSM only for JSM, SAM1 and SMS never; prefixes may narrow, not widen', () => {
  expect(() => assertKey('SFAGT1A2B3')).not.toThrow()
  expect(() => assertKey('SFAGT1A2B3-12')).not.toThrow()
  expect(() => assertKey('SFJSM-3')).toThrow(/outside the software e2e prefix SFAGT/)
  expect(() => assertKey('SFJSM-3', 'jsm')).not.toThrow()
  expect(() => assertKey('SFAGT1-3', 'jsm')).toThrow(/outside the jsm e2e prefix SFJSM/)
  for (const scope of ['software', 'jsm'] as const) {
    for (const key of ['SAM1', 'SAM1-1', 'SMS', 'SMS-42', 'ABC', 'PROD-1']) expect(() => assertKey(key, scope), key).toThrow(/refusing/)
  }
  withEnv({ JIRA_E2E_PROJECT_PREFIX: 'SFAGTX' })
  expect(prefixFor('software')).toBe('SFAGTX')
  expect(() => assertKey('SFAGT1')).toThrow(/outside/)
  for (const wide of ['S', 'SAM', 'SF', 'ABCDE']) {
    withEnv({ JIRA_E2E_PROJECT_PREFIX: wide })
    expect(() => assertKey('SFAGT1'), wide).toThrow(/JIRA_E2E_PROJECT_PREFIX/)
  }
  withEnv({ JIRA_E2E_PROJECT_PREFIX: undefined })
  for (const scope of ['software', 'jsm'] as const) {
    const run = runProjectKey(scope)
    expect(run).toMatch(scope === 'software' ? /^SFAGT[A-Z0-9]{5}$/ : /^SFJSM[A-Z0-9]{5}$/)
  }
})

test('G3 every key in a path or body is checked against the scope of the site it targets', () => {
  withEnv({ JIRA_E2E_SITE: 'e2e-sandbox.atlassian.net', JIRA_E2E_JSM_SITE: 'e2e-jsm.atlassian.net' })
  expect(keysInPath('/rest/api/3/issue/SFAGT1-2/comment/100')).toEqual(['SFAGT1-2'])
  expect(keysInPath('/rest/api/3/project/SFAGT1/properties/snowflake-agents-embed.settings')).toEqual(['SFAGT1'])
  expect(keysInPath('/rest/servicedeskapi/request/SFJSM-3/comment')).toEqual(['SFJSM-3'])
  expect(keysInPath('/rest/api/3/issue/10007')).toEqual([])
  expect(keysInBody({ fields: { project: { key: 'SAM1' }, issuetype: { name: 'Task' } } })).toEqual(['SAM1'])
  expect(keysInBody({ inwardIssue: { key: 'SFAGT1-1' }, outwardIssue: { key: 'SMS-9' } })).toEqual(['SFAGT1-1', 'SMS-9'])
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/issue/SFAGT1-2`, undefined, 'software')).not.toThrow()
  expect(() => guardRequest(`${JSM}/rest/servicedeskapi/request/SFJSM-3`, undefined, 'jsm')).not.toThrow()
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/issue/SAM1-2`, undefined, 'software')).toThrow(/protected/)
  expect(() => guardRequest(`${JSM}/rest/api/3/issue/SMS-2`, undefined, 'jsm')).toThrow(/protected/)
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/issue`, { fields: { project: { key: 'SMS' } } }, 'software')).toThrow(/protected/)
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/issueLink`, { inwardIssue: { key: 'SFAGT1-1' }, outwardIssue: { key: 'OPS-1' } }, 'software')).toThrow(/outside/)
  // Each site takes only its own scope's keys.
  expect(() => guardRequest(`${JSM}/rest/api/3/issue/SFAGT1-2`, undefined, 'software')).toThrow(/not the software e2e site/)
  expect(() => guardRequest(`${JSM}/rest/api/3/issue/SFAGT1-2`, undefined, 'jsm')).toThrow(/outside the jsm/)
  expect(() => guardRequest(`${SANDBOX}/rest/servicedeskapi/request/SFJSM-3`, undefined, 'jsm')).toThrow(/not the jsm e2e site/)
  expect(() => guardRequest('https://prod.atlassian.net/rest/api/3/issue/SFAGT1-2', undefined, 'software')).toThrow(/not the software e2e site/)
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/project/search`, undefined, 'software')).toThrow(/not a project or issue key/)
})

test('G4 with no JSM site, JSM specs fall back to the sandbox, still SFJSM only', () => {
  withEnv({ JIRA_E2E_SITE: 'e2e-sandbox.atlassian.net' })
  expect(() => guardRequest(`${SANDBOX}/rest/servicedeskapi/request/SFJSM-3`, undefined, 'jsm')).not.toThrow()
  expect(() => guardRequest(`${SANDBOX}/rest/api/3/issue/SFAGT1-3`, undefined, 'jsm')).toThrow(/outside the jsm/)
})

test('G5 guardedFetch refuses before any network call', async () => {
  withEnv({ JIRA_E2E_SITE: 'e2e-sandbox.atlassian.net', JIRA_USERNAME: 'e2e@example.com', JIRA_API_TOKEN: 'not-a-token' })
  const f = guardedFetch()
  await expect(f(`${SANDBOX}/rest/api/3/issue/SAM1-1`, { method: 'GET' })).rejects.toThrow(/protected/)
  await expect(f(`${SANDBOX}/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields: { project: { key: 'SMS' } } }) })).rejects.toThrow(/protected/)
  await expect(guardedFetch('jsm')(`${SANDBOX}/rest/api/3/issue/SFAGT1-1`, { method: 'GET' })).rejects.toThrow(/outside the jsm/)
})
