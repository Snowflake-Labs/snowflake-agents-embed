import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export interface Capabilities {
  thinking: boolean
  skill: string | null
  mcp: boolean
  codeExecution: boolean
  agentFqn?: string
}

const DEFAULTS: Capabilities = { thinking: true, skill: null, mcp: false, codeExecution: false }

/** Written by scripts/e2e/e2e-agent.sh; missing file means "assume nothing beyond thinking". */
export function loadCapabilities(): Capabilities {
  const file = process.env.E2E_CAPABILITIES ?? resolve(process.cwd(), 'e2e/results/capabilities.json')
  if (!existsSync(file)) return DEFAULTS
  try {
    return { ...DEFAULTS, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Capabilities>) }
  } catch {
    return DEFAULTS
  }
}
