// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

// The admin write-back ceiling every host reads the same way: `<PREFIX>_ALLOW_WRITEBACK` turns it
// on, `<PREFIX>_WRITEBACK_KINDS` (CSV) narrows it. Unknown kinds are dropped; off means no kinds.

export interface WritebackCeiling {
  allowWriteback: boolean
  writebackKinds: string[]
}

const truthy = (v: string | undefined) => v === 'true' || v === '1'

export function parseWritebackCeilingEnv(prefix: string, kinds: readonly string[], env: NodeJS.ProcessEnv): WritebackCeiling {
  const allowWriteback = truthy(env[`${prefix}_ALLOW_WRITEBACK`])
  const raw = env[`${prefix}_WRITEBACK_KINDS`]?.trim()
  const listed = raw ? raw.split(',').map((s) => s.trim()).filter((k) => kinds.includes(k)) : [...kinds]
  return { allowWriteback, writebackKinds: allowWriteback ? [...new Set(listed)] : [] }
}
