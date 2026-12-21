import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { slackLocalPatHost, slackSpaHost } from '../../../e2e/shared/hosts/slack.js'

defineFeatureSpecs(process.env.E2E_SLACK_LOCAL === '1' ? slackLocalPatHost() : slackSpaHost(process.env.E2E_AUTH_MODE ?? 'worker'))
