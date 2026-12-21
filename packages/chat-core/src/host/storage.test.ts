import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetHostAdapter, setHostAdapter } from './hostAdapter.js'
import { createMemoryStorage, hostStorage } from './storage.js'

afterEach(() => {
  vi.unstubAllGlobals()
  resetHostAdapter()
  setHostAdapter({ baseUrl: () => '', headers: () => ({}) })
  sessionStorage.clear()
  localStorage.clear()
})

describe('hostStorage', () => {
  it('defaults to the browser storage for each scope', () => {
    hostStorage('session').setItem('k', 'v')
    expect(sessionStorage.getItem('k')).toBe('v')
    hostStorage('local').setItem('k', 'l')
    expect(localStorage.getItem('k')).toBe('l')
  })

  it('prefers the host adapter storage', () => {
    const storage = createMemoryStorage()
    setHostAdapter({ baseUrl: () => '', headers: () => ({}), storage })
    hostStorage('session').setItem('k', 'v')
    expect(storage.getItem('k')).toBe('v')
    expect(sessionStorage.getItem('k')).toBeNull()
  })

  it('falls back to memory when browser storage is unavailable or throws', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
      removeItem: () => { throw new Error('denied') },
    })
    const s = hostStorage('session')
    s.setItem('k', 'v')
    expect(s.getItem('k')).toBe('v')
    s.removeItem('k')
    expect(s.getItem('k')).toBeNull()
  })
})
