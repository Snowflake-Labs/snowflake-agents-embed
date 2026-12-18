import { defineFeatureSpecs } from '../../../e2e/shared/features.js'
import { sigmaLiveHost, sigmaLocalPatHost } from '../../../e2e/shared/hosts/sigma.js'
import { e2eAuthMode } from './load-env.js'

defineFeatureSpecs(process.env.E2E_SIGMA_LOCAL === '1' ? sigmaLocalPatHost() : sigmaLiveHost(e2eAuthMode() ?? 'live'))
