/** Refuses to run a harness against a missing or stale SPA build, which passes or fails specs for the wrong code. */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

function newestMtime(dir: string): number {
  let newest = 0
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of entries) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    const st = statSync(p)
    newest = Math.max(newest, st.isDirectory() ? newestMtime(p) : st.mtimeMs)
  }
  return newest
}

/**
 * `pkg` is the host SPA package (packages/<pkg>); its build is `packages/<pkg>/<dist>/index.html`. The build is stale
 * when any file under the package's src/ or chat-core's src/ is newer than it.
 */
export function requireFreshHarness(pkg: string, buildScript: string, dist = 'dist-harness'): void {
  const root = process.cwd()
  const index = resolve(root, 'packages', pkg, dist, 'index.html')
  if (!existsSync(index)) throw new Error(`packages/${pkg}/${dist} is missing; run \`npm run ${buildScript}\` first`)
  const built = statSync(index).mtimeMs
  const src = Math.max(newestMtime(resolve(root, 'packages', pkg, 'src')), newestMtime(resolve(root, 'packages/chat-core/src')))
  if (src > built) throw new Error(`packages/${pkg}/${dist} is older than its sources; run \`npm run ${buildScript}\` first`)
}
