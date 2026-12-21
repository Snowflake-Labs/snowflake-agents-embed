import { getHostAdapterOrNull } from './hostAdapter.js'

export interface HostStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function createMemoryStorage(): HostStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
  }
}

const memory = { local: createMemoryStorage(), session: createMemoryStorage() }

function browserStorage(kind: 'local' | 'session'): HostStorage | null {
  try {
    return kind === 'local' ? localStorage : sessionStorage
  } catch {
    return null // sandboxed iframe: touching the property throws
  }
}

/**
 * Storage for `kind`, resolved on every call: the host's `storage` if set, else the browser's,
 * else an in-memory store when the browser's is unavailable or throws.
 */
export function hostStorage(kind: 'local' | 'session'): HostStorage {
  const resolve = (): HostStorage => getHostAdapterOrNull()?.storage ?? browserStorage(kind) ?? memory[kind]
  const guarded = <T>(op: (s: HostStorage) => T, fallback: (s: HostStorage) => T): T => {
    try { return op(resolve()) } catch { return fallback(memory[kind]) }
  }
  return {
    getItem: (k) => guarded((s) => s.getItem(k), (m) => m.getItem(k)),
    setItem: (k, v) => guarded((s) => s.setItem(k, v), (m) => m.setItem(k, v)),
    removeItem: (k) => guarded((s) => s.removeItem(k), (m) => m.removeItem(k)),
  }
}
