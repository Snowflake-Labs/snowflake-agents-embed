export interface ParameterLike {
  name?: string
  dataType?: string
  allowableValues?: {
    type?: string
    allowableValues?: Array<{ value?: unknown; formattedValue?: unknown }>
    minValue?: { value?: unknown; formattedValue?: unknown }
    maxValue?: { value?: unknown; formattedValue?: unknown }
    stepSize?: unknown
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Parses "£60,000", "7%", numeric text. `%` yields a fraction (7% → 0.07). */
export function parseNumber(raw: string): number | undefined {
  const s = raw.trim()
  const pct = s.endsWith('%')
  const cleaned = s.replace(/%$/, '').replace(/[^\d.eE+-]/g, '')
  if (!cleaned || !/\d/.test(cleaned)) return undefined
  const n = Number(cleaned)
  if (!Number.isFinite(n)) return undefined
  return pct ? n / 100 : n
}

function boundNumber(v: unknown): number | undefined {
  if (v == null || v === '') return undefined
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** Coerce user text to a parameter's value, enforcing its list/range/step. Throws a user-facing Error. */
export function coerceParameterValue(p: ParameterLike, raw: string): string | number | boolean | Date {
  const type = String(p.dataType ?? '').toLowerCase()
  const allowable = p.allowableValues
  const kind = String(allowable?.type ?? '').toLowerCase()
  if (kind === 'list') {
    const options = allowable?.allowableValues ?? []
    const want = raw.trim().toLowerCase()
    const hit = options.find((o) =>
      String(o.value ?? '').toLowerCase() === want || String(o.formattedValue ?? '').toLowerCase() === want)
      ?? (['int', 'float'].includes(type)
        ? options.find((o) => Number(o.value) === parseNumber(raw))
        : undefined)
    if (!hit) {
      const shown = options.map((o) => o.formattedValue ?? o.value).join(', ')
      throw new Error(`"${raw}" is not an allowed value for ${p.name}. Choose one of: ${shown}.`)
    }
    return hit.value as string | number | boolean
  }
  if (type === 'int' || type === 'float') {
    const n = parseNumber(raw)
    if (n === undefined) throw new Error(`${p.name} needs a number, got "${raw}".`)
    const value = type === 'int' ? Math.round(n) : n
    if (kind === 'range' && allowable) {
      // Hosts report bounds as strings and silently clamp or snap out-of-step values.
      const min = boundNumber(allowable.minValue?.value)
      const max = boundNumber(allowable.maxValue?.value)
      const step = boundNumber(allowable.stepSize)
      if (min !== undefined && value < min) throw new Error(`${p.name} must be at least ${allowable.minValue?.formattedValue ?? min}.`)
      if (max !== undefined && value > max) throw new Error(`${p.name} must be at most ${allowable.maxValue?.formattedValue ?? max}.`)
      if (step !== undefined && step > 0) {
        const steps = (value - (min ?? 0)) / step
        if (Math.abs(steps - Math.round(steps)) > 1e-6) {
          const near = (min ?? 0) + Math.round(steps) * step
          throw new Error(`${p.name} moves in steps of ${step}${min !== undefined ? ` from ${min}` : ''}; the nearest allowed value is ${Number(near.toPrecision(12))}.`)
        }
      }
    }
    return value
  }
  if (type === 'bool') return /^(true|yes|1|on)$/i.test(raw.trim())
  if ((type === 'date' || type === 'date-time') && ISO_DATE.test(raw.trim())) return new Date(`${raw.trim()}T00:00:00Z`)
  return raw
}
