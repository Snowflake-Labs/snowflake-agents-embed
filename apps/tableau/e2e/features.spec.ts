import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { tableauCloudHost, tableauLocalPatHost } from '../../../e2e/shared/hosts/tableau.js'
import { e2eAuthMode } from './load-env.js'

defineFeatureSpecs(process.env.E2E_TABLEAU_LOCAL === '1' ? tableauLocalPatHost() : tableauCloudHost(e2eAuthMode() ?? 'cloud'))
