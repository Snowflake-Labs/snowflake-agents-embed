import { afterEach, describe, expect, it } from 'vitest'
import {
  configureDialogPayload,
  DEFAULT_CEILING,
  parseAdminCeiling,
  setCachedCeiling,
} from './adminCeiling.js'

afterEach(() => {
  setCachedCeiling({ ...DEFAULT_CEILING })
  sessionStorage.clear()
})

describe('parseAdminCeiling', () => {
  it('requires allowWriteback to be exactly true', () => {
    expect(parseAdminCeiling({ allowWriteback: 'true' }).allowWriteback).toBe(false)
    expect(parseAdminCeiling({ allowWriteback: true, writebackKinds: ['applyFilter'] })).toMatchObject({
      allowWriteback: true,
      writebackKinds: ['applyFilter'],
    })
  })
})

describe('configureDialogPayload', () => {
  it('is a space until a real ceiling is cached (Tableau rejects an empty payload)', () => {
    expect(configureDialogPayload()).toBe(' ')
  })

  it('serializes a fetched ceiling so Tableau can pass it into the dialog', () => {
    setCachedCeiling({
      ...DEFAULT_CEILING,
      allowWriteback: true,
      writebackKinds: ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'],
    })
    expect(JSON.parse(configureDialogPayload())).toMatchObject({ allowWriteback: true })
  })
})
