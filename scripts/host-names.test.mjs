// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostNameIn } from './host-names.mjs'

test('flags SAP host names as their own token', () => {
  for (const line of ["kind: 'sap-action'", 'const sapEvent = 1', 'SAP_USER_MAP', 'SAP', 'x.Sap.y', 'ushell.Container', 'xsuaa token']) {
    assert.ok(hostNameIn(line), line)
  }
})

test('leaves words that merely contain "sap" alone', () => {
  for (const line of ['isApiPath(path)', 'agentsApi.list()', 'a handle that disappears', 'const wsapi = 1', 'Sapphire']) {
    assert.equal(hostNameIn(line), null, line)
  }
})

test('still flags the existing hosts', () => {
  for (const line of ['teams', 'ServiceNow', 'web-sdk', 'Power BI']) assert.ok(hostNameIn(line), line)
})
