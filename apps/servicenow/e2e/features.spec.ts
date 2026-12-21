import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { servicenowBridgeHost, servicenowLocalPatHost } from '../../../e2e/shared/hosts/servicenow.js'

defineFeatureSpecs(process.env.E2E_SERVICENOW_LOCAL === '1' ? servicenowLocalPatHost() : servicenowBridgeHost(process.env.E2E_AUTH_MODE ?? 'external-oauth'))
