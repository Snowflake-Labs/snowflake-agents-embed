/**
 * Live comment bot (@live, never on PRs): the deployed Forge trigger -> edge -> SPCS server -> reply comment.
 * Posts as the e2e user over REST on a throwaway SFAGT<run> issue (deleted afterwards) and polls for the app's reply.
 * The hidden-email path is manual: hide the e2e user's email in the Atlassian profile, post "/snowflake hi" and
 * expect a reply that explains the email is hidden (docs/jira/jira-troubleshooting.md). It is not automated
 * because it changes the account's profile.
 * Run: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=live-bot
 */
import { expect, test } from '@playwright/test'
import { adfText, comments, createIssue, createProject, deleteProject, myself, pollFor, rest, runProjectKey, type Comment } from '../helpers/site.js'
import { skipOrFail } from '../helpers/gate.js'
import { liveRestSkipReason } from '../load-env.js'

const REPLY_TIMEOUT_MS = 120_000
const trigger = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

type Node = { type?: string; attrs?: { id?: string }; content?: Node[] }
const mentions = (n: unknown, accountId: string): boolean => {
  const node = n as Node
  return (node?.type === 'mention' && node.attrs?.id === accountId) || (node?.content ?? []).some((c) => mentions(c, accountId))
}

test.describe.configure({ mode: 'serial' })

let project = ''
let issue = ''
let me: Awaited<ReturnType<typeof myself>>

test.beforeAll(async () => {
  skipOrFail(liveRestSkipReason())
  me = await myself()
  project = runProjectKey()
  await createProject(project, `Snowflake Agents e2e bot ${project}`)
  issue = (await createIssue(project, 'e2e: shipments to the East are late', {
    description: trigger('Carrier delays in the East since Monday; about 7% of orders are late.'),
  })).key
})

test.afterAll(async () => {
  if (project) await deleteProject(project)
})

const botReplies = async (): Promise<Comment[]> => (await comments(issue)).filter((c) => c.author?.accountId !== me.accountId)

async function post(text: string): Promise<string> {
  const { json } = await rest<{ id: string }>('POST', `/rest/api/3/issue/${issue}/comment`, { body: trigger(text) })
  return json.id
}

test('@live BOT1 a /snowflake comment gets one reply from the app that mentions the author', async () => {
  await post('/snowflake In one sentence, what is this issue about?')
  const replies = await pollFor(async () => {
    const r = await botReplies()
    return r.length ? r : undefined
  }, REPLY_TIMEOUT_MS)
  if (!replies) {
    test.info().annotations.push({ type: 'cap-skip', description: 'no bot reply within 120 s (is the trigger deployed and the server READY?)' })
  }
  expect(replies, 'a reply from the app within 120 s').toBeTruthy()
  expect(replies!).toHaveLength(1)
  expect(mentions(replies![0].body, me.accountId)).toBe(true)
  expect(adfText(replies![0].body).trim().length).toBeGreaterThan(0)
  // An answer, not an identity refusal: in external-oauth the e2e account must be mappable (visible email or JIRA_USER_MAP).
  expect(adfText(replies![0].body)).not.toMatch(/couldn't match your Jira account|couldn't sign you in/i)
})

test('@live BOT2 no duplicate replies: a redelivery adds nothing; a re-post gets its own reply', async () => {
  // Forge retries deliveries; the server dedupes on the comment id, so the count must not grow on its own.
  await new Promise((r) => setTimeout(r, 30_000))
  expect(await botReplies()).toHaveLength(1)
  await post('/snowflake In one sentence, what is this issue about?')
  const two = await pollFor(async () => {
    const r = await botReplies()
    return r.length >= 2 ? r : undefined
  }, REPLY_TIMEOUT_MS)
  expect(two, 'a second reply for the re-post').toBeTruthy()
  await new Promise((r) => setTimeout(r, 20_000))
  expect(await botReplies()).toHaveLength(2)
})

test('@live BOT3 an ordinary comment gets no reply', async () => {
  const before = (await botReplies()).length
  await post('Thanks, I will look at the carrier report tomorrow.')
  await new Promise((r) => setTimeout(r, 45_000))
  expect(await botReplies()).toHaveLength(before)
})

test.fixme('@live BOT4 a hidden email is explained in the reply (manual: needs the e2e profile email hidden)', async () => {})
