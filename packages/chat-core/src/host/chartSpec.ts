// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Chart-spec hygiene for hosts that render agent charts outside AppShell (a server-side PNG
// renderer, for example). DOM-free, so a Node host may import it.
export { sanitizeChartSpec, denyAllVegaLoader } from '../lib/sanitizeChartSpec.js'
