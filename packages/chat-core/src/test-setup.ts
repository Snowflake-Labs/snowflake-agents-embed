// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// vitest setup file. Tests that care about host-specific header/URL behavior
// (agentRun.test.ts, threads.test.ts) still set their own adapter explicitly.
import { installTestEnv } from '../config/test-setup.js'

installTestEnv({
  baseUrl: () => '',
  headers: (token, extra) => ({ 'X-User-Access-Token': token ?? '', ...extra }),
})
