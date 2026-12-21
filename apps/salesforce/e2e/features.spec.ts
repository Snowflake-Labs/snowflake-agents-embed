import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { salesforceLocalPatHost, salesforceLightningHost } from '../../../e2e/shared/hosts/salesforce.js'

defineFeatureSpecs(process.env.E2E_SALESFORCE_LOCAL === '1' ? salesforceLocalPatHost() : salesforceLightningHost(process.env.E2E_AUTH_MODE ?? 'worker'))
