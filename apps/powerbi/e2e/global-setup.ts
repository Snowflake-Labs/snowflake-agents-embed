import { execFileSync } from 'node:child_process'
import { strFromU8, unzipSync } from 'fflate'
import { request } from 'node:https'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { EDGE_ORIGIN, EMBED_FILE, STATE_DIR, loadRepoEnv, requireEnv } from './load-env.js'

const VISUAL_GUID = 'SnowflakeAgentsPbi3C91D7'
const VISUAL_DIR = `CustomVisuals/${VISUAL_GUID}/resources`
type Part = { path: string; payload: string; payloadType: 'InlineBase64' }
const part = (path: string, text: string): Part => ({ path, payload: Buffer.from(text).toString('base64'), payloadType: 'InlineBase64' })
const REPORT_NAME = 'Snowflake Agents E2E'
const MODEL_NAME = 'Snowflake Agents E2E Model'
const REPORT_DIR = resolve(process.cwd(), 'apps/powerbi/e2e/report')
const MODEL_DIR = resolve(process.cwd(), 'apps/powerbi/e2e/model')
const PBIVIZ_FILE = resolve(process.cwd(), 'packages/powerbi/dist/snowflakeAgents.pbiviz')

/** Builds a shared-secret .pbiviz for the e2e edge origin and unpacks it into PBIR CustomVisual resource parts. */
function buildTestVisual(): Part[] {
  execFileSync('bash', [resolve(process.cwd(), 'apps/powerbi/scripts/package-visual.sh')], {
    stdio: 'ignore',
    env: {
      ...process.env,
      POWERBI_EDGE_URL: EDGE_ORIGIN,
      POWERBI_AUTH_MODE: 'shared-secret',
      POWERBI_SHARED_SECRET: 'e2e-not-a-secret',
      ALLOW_POWERBI_SHARED_SECRET_BUILD: '1',
    },
  })
  const files = unzipSync(new Uint8Array(readFileSync(PBIVIZ_FILE)))
  const pkg = files['package.json']
  const entry = files[`resources/${VISUAL_GUID}.pbiviz.json`]
  if (!pkg || !entry) throw new Error('pbiviz is missing package.json or its resource json')
  return [
    part(`CustomVisuals/${VISUAL_GUID}/package.json`, strFromU8(pkg)),
    part(`${VISUAL_DIR}/${VISUAL_GUID}.pbiviz.json`, strFromU8(entry)),
  ]
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status}`)
  return (await res.json()) as T
}

/** fetch() reports EPIPE when the server answers a large body early; node:https surfaces the status. */
function postLarge(url: string, headers: Record<string, string>, body: string): Promise<Response> {
  return new Promise((ok, fail) => {
    const req = request(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const h = new Headers()
        for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h.set(k, v)
        const status = res.statusCode ?? 0
        ok(new Response(status === 202 || status === 204 ? null : Buffer.concat(chunks), { status, headers: h }))
      })
    })
    req.on('error', fail)
    req.end(body)
  })
}

async function token(scope: string, tenant: string, id: string, secret: string): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret, scope }),
  })
  return (await json<{ access_token: string }>(res, 'service principal token')).access_token
}

function definitionParts(
  root: string = REPORT_DIR,
  substitute: Record<string, string> = {},
): Array<{ path: string; payload: string; payloadType: 'InlineBase64' }> {
  const parts: Array<{ path: string; payload: string; payloadType: 'InlineBase64' }> = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (name !== 'README.md') {
        parts.push({
          path: relative(root, p).split('\\').join('/'),
          payload: Buffer.from(
            Object.entries(substitute).reduce((t, [k, v]) => t.split(k).join(v), readFileSync(p, 'utf8')),
          ).toString('base64'),
          payloadType: 'InlineBase64',
        })
      }
    }
  }
  walk(root)
  if (!parts.length) {
    throw new Error('apps/powerbi/e2e/report has no definition files; see report/README.md')
  }
  return parts
}

/** Wait for a Fabric long-running operation (202 + Location). */
async function awaitOperation(res: Response, fabric: string): Promise<void> {
  if (res.status !== 202) {
    if (!res.ok) throw new Error(`Fabric request failed: HTTP ${res.status}`)
    return
  }
  const url = res.headers.get('location')
  if (!url) return
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2_000))
    const st = await json<{ status: string; error?: { errorCode?: string; message?: string } }>(await fetch(url, { headers: { authorization: `Bearer ${fabric}` } }), 'operation poll')
    if (st.status === 'Succeeded') return
    if (st.status === 'Failed') throw new Error(`Fabric operation failed: ${st.error?.errorCode ?? ''} ${st.error?.message ?? ''}`.trim())
  }
  throw new Error('Fabric operation timed out')
}

/**
 * Publishes/updates the test report with the service principal and mints an embed token.
 * Writes only { reportId, embedUrl, embedToken } to .state/embed.json (gitignored); never logs secrets.
 */
export default async function globalSetup(): Promise<void> {
  loadRepoEnv()
  if (process.env.E2E_SKIP_PUBLISH === '1') return
  const env = requireEnv('PBI_TENANT_ID', 'PBI_CLIENT_ID', 'PBI_CLIENT_SECRET', 'PBI_WORKSPACE_ID')
  const ws = env.PBI_WORKSPACE_ID

  const fabric = await token('https://api.fabric.microsoft.com/.default', env.PBI_TENANT_ID, env.PBI_CLIENT_ID, env.PBI_CLIENT_SECRET)
  const pbi = await token('https://analysis.windows.net/powerbi/api/.default', env.PBI_TENANT_ID, env.PBI_CLIENT_ID, env.PBI_CLIENT_SECRET)
  const fh = { authorization: `Bearer ${fabric}`, 'content-type': 'application/json' }
  const fbase = `https://api.fabric.microsoft.com/v1/workspaces/${ws}/reports`

  const mbase = `https://api.fabric.microsoft.com/v1/workspaces/${ws}/semanticModels`
  const modelDef = { parts: definitionParts(MODEL_DIR) }
  const models = await json<{ value: Array<{ id: string; displayName: string }> }>(await fetch(mbase, { headers: fh }), 'list models')
  const existingModel = models.value.find((m) => m.displayName === MODEL_NAME)
  await awaitOperation(
    existingModel
      ? await fetch(`${mbase}/${existingModel.id}/updateDefinition`, { method: 'POST', headers: fh, body: JSON.stringify({ definition: modelDef }) })
      : await fetch(mbase, { method: 'POST', headers: fh, body: JSON.stringify({ displayName: MODEL_NAME, definition: modelDef }) }),
    fabric,
  )
  const modelsAfter = await json<{ value: Array<{ id: string; displayName: string }> }>(await fetch(mbase, { headers: fh }), 'list models')
  const model = modelsAfter.value.find((m) => m.displayName === MODEL_NAME)
  if (!model) throw new Error('Test semantic model not found after publish')

  const rbase = `https://api.powerbi.com/v1.0/myorg/groups/${ws}/datasets/${model.id}/refreshes`
  const rh = { authorization: `Bearer ${pbi}`, 'content-type': 'application/json' }
  const kick = await fetch(rbase, { method: 'POST', headers: rh, body: JSON.stringify({ type: 'full' }) })
  if (!kick.ok) throw new Error(`model refresh failed to start: HTTP ${kick.status}`)
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    const hist = await json<{ value: Array<{ status: string }> }>(await fetch(`${rbase}?$top=1`, { headers: rh }), 'refresh status')
    const status = hist.value[0]?.status
    if (status === 'Completed') break
    if (status === 'Failed') throw new Error('model refresh failed')
    if (i === 59) throw new Error('model refresh timed out')
  }

  const list = await json<{ value: Array<{ id: string; displayName: string }> }>(await fetch(fbase, { headers: fh }), 'list reports')
  const existing = list.value.find((r) => r.displayName === REPORT_NAME)
  const definition = { parts: [...definitionParts(REPORT_DIR, { __SEMANTIC_MODEL_ID__: model.id }), ...buildTestVisual()] }
  if (existing) {
    await awaitOperation(
      await postLarge(`${fbase}/${existing.id}/updateDefinition`, fh, JSON.stringify({ definition })),
      fabric,
    )
  } else {
    await awaitOperation(
      await postLarge(fbase, fh, JSON.stringify({ displayName: REPORT_NAME, definition })),
      fabric,
    )
  }

  const after = await json<{ value: Array<{ id: string; displayName: string }> }>(await fetch(fbase, { headers: fh }), 'list reports')
  const report = after.value.find((r) => r.displayName === REPORT_NAME)
  if (!report) throw new Error('Test report not found after publish')

  const ph = { authorization: `Bearer ${pbi}`, 'content-type': 'application/json' }
  const meta = await json<{ embedUrl: string }>(
    await fetch(`https://api.powerbi.com/v1.0/myorg/groups/${ws}/reports/${report.id}`, { headers: ph }),
    'report metadata',
  )
  const gen = await json<{ token: string }>(
    await fetch(`https://api.powerbi.com/v1.0/myorg/groups/${ws}/reports/${report.id}/GenerateToken`, {
      method: 'POST',
      headers: ph,
      body: JSON.stringify({ accessLevel: 'View' }),
    }),
    'embed token',
  )
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(EMBED_FILE, JSON.stringify({ reportId: report.id, embedUrl: meta.embedUrl, embedToken: gen.token }), { mode: 0o600 })
}
