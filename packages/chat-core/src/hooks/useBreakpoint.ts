// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { useState, useEffect } from 'react'

export type Breakpoint = 'wide' | 'mid' | 'narrow'

function classify(w: number): Breakpoint {
  if (w >= 1100) return 'wide'
  if (w >= 700) return 'mid'
  return 'narrow'
}

// A callback ref, so the observer attaches when the shell mounts even if the caller first renders
// a loading or error screen without it.
export function useBreakpoint(): { bp: Breakpoint; ref: (el: HTMLDivElement | null) => void } {
  const [el, ref] = useState<HTMLDivElement | null>(null)
  const [bp, setBp] = useState<Breakpoint>('mid')

  useEffect(() => {
    if (!el) return
    setBp(classify(el.offsetWidth))
    if (typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(([entry]) => {
      setBp(classify(entry.contentRect.width))
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [el])

  return { bp, ref }
}
