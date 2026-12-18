import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { teamsHost, type TeamsMode } from '../../../e2e/shared/hosts/teams.js'
import { loadRepoEnv } from './load-env.js'

loadRepoEnv()

const MODES: TeamsMode[] = ['worker', 'node-edge', 'local-pat', 'local-oauth']
const mode = (process.env.E2E_TEAMS_MODE ?? 'worker') as TeamsMode
if (!MODES.includes(mode)) throw new Error(`E2E_TEAMS_MODE must be one of ${MODES.join(', ')}`)

defineFeatureSpecs(teamsHost(mode))
