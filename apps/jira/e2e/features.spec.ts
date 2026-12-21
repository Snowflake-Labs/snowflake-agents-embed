import { test } from '@playwright/test'
import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { jiraForgeHost, jiraLocalPatHost } from '../../../e2e/shared/hosts/jira.js'
import { skipOrFail } from './helpers/gate.js'
import { createIssue, createProject, deleteProject, runProjectKey } from './helpers/site.js'
import { liveSkipReason } from './load-env.js'

if (process.env.E2E_JIRA_LOCAL === '1') {
  defineFeatureSpecs(jiraLocalPatHost())
} else {
  // The live panel runs on a throwaway SFAGT<run> project and issue, deleted afterwards.
  const run = { project: '', issue: '' }
  test.beforeAll(async () => {
    skipOrFail(liveSkipReason())
    run.project = runProjectKey()
    await createProject(run.project, `Snowflake Agents e2e features ${run.project}`)
    run.issue = (await createIssue(run.project, 'Snowflake Agents e2e: feature suite')).key
  })
  test.afterAll(async () => {
    if (run.project) await deleteProject(run.project)
  })
  defineFeatureSpecs(jiraForgeHost(process.env.E2E_AUTH_MODE ?? 'worker', () => run.issue))
}
