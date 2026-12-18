// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { toolLabel, stepLabel } from './toolLabel'

describe('stepLabel', () => {
  it('names code-sandbox steps instead of falling back to "Running bash"', () => {
    expect(stepLabel('bash', 'done')).toBe('Ran code')
    expect(stepLabel('bash', 'running')).toBe('Running code')
    expect(stepLabel('read', 'done')).toBe('Read a file')
  })
})

describe('toolLabel', () => {
  it('returns the mapped label for a known tool type', () => {
    expect(toolLabel('system_execute_sql')).toBe('Executing SQL...')
  })

  it('de-snake-cases an unmapped tool type instead of leaking the raw identifier', () => {
    expect(toolLabel('custom_bash_tool')).toBe('Running custom bash tool...')
  })

  it('leaves an unmapped non-snake-case type as-is', () => {
    expect(toolLabel('bash')).toBe('Running bash...')
  })
})
