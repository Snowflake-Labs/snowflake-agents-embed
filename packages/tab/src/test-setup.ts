// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// vitest setup file
import { installTestEnv } from '../../chat-core/config/test-setup.js'
import { tabHostAdapter } from './host/hostAdapter.js'

installTestEnv(tabHostAdapter)
