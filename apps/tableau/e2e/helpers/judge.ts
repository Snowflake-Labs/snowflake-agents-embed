/** LLM judge: scores an answer 0-1 with Snowflake AI_COMPLETE over the SQL API. Never throws: a failure is "skipped". */
export interface JudgeResult { score: number; rationale: string }
export type JudgeOutcome = ({ skipped: false } & JudgeResult) | { skipped: true; reason: string }

export function judgeMin(): number {
  const n = Number(process.env.E2E_JUDGE_MIN ?? '0.7')
  return Number.isFinite(n) ? n : 0.7
}

const SCHEMA = {
  type: 'json',
  schema: {
    type: 'object',
    properties: { score: { type: 'number' }, rationale: { type: 'string' } },
    required: ['score', 'rationale'],
  },
}

export async function judge(question: string, answer: string, rubric: string): Promise<JudgeOutcome> {
  const base = (process.env.SNOWFLAKE_ACCOUNT_URL ?? '').replace(/\/$/, '')
  const pat = process.env.SNOWFLAKE_PAT ?? ''
  const model = process.env.E2E_JUDGE_MODEL
  if (!base || !pat || !model) return { skipped: true, reason: 'SNOWFLAKE_ACCOUNT_URL, SNOWFLAKE_PAT or E2E_JUDGE_MODEL not set' }
  const prompt =
    'You grade an analytics assistant. Score 0 to 1 how well the ANSWER meets the RUBRIC for the QUESTION. ' +
    'Judge only the text given; do not reward length.\n' +
    `QUESTION: ${question}\nRUBRIC: ${rubric}\nANSWER:\n${answer.slice(0, 6000)}`
  try {
    const res = await fetch(`${base}/api/v2/statements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${pat}`,
        'x-snowflake-authorization-token-type': 'PROGRAMMATIC_ACCESS_TOKEN',
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        statement: 'SELECT AI_COMPLETE(?, ?, OBJECT_CONSTRUCT(\'response_format\', PARSE_JSON(?))) AS R',
        bindings: {
          '1': { type: 'TEXT', value: model },
          '2': { type: 'TEXT', value: prompt },
          '3': { type: 'TEXT', value: JSON.stringify(SCHEMA) },
        },
        role: process.env.E2E_JUDGE_ROLE || undefined,
        warehouse: process.env.E2E_JUDGE_WAREHOUSE || undefined,
        timeout: 120,
      }),
      signal: AbortSignal.timeout(130_000),
    })
    if (!res.ok) return { skipped: true, reason: `SQL API ${res.status}` }
    const out = (await res.json()) as { data?: string[][] }
    const raw = out.data?.[0]?.[0]
    if (!raw) return { skipped: true, reason: 'empty judge response' }
    const parsed = JSON.parse(raw) as Partial<JudgeResult>
    const score = Number(parsed.score)
    if (!Number.isFinite(score)) return { skipped: true, reason: 'judge returned no numeric score' }
    return { skipped: false, score: Math.min(1, Math.max(0, score)), rationale: String(parsed.rationale ?? '') }
  } catch (e) {
    return { skipped: true, reason: e instanceof Error ? e.message : String(e) }
  }
}
