import type { WritebackRegistration } from './fence.js'

export type ChipState =
  | { status: 'idle'; message: '' }
  | { status: 'applying' | 'done' | 'cancelled' | 'error'; message: string }

export type ChipEvent =
  | { type: 'apply'; message: string }
  | { type: 'done'; message: string }
  | { type: 'error'; message: string }
  | { type: 'cancel' }

export const IDLE_CHIP: ChipState = { status: 'idle', message: '' }

/** Only `idle` accepts `apply`/`cancel`; terminal states ignore every event. */
export function chipReducer(state: ChipState, event: ChipEvent): ChipState {
  switch (event.type) {
    case 'apply': return state.status === 'idle' ? { status: 'applying', message: event.message } : state
    case 'cancel': return state.status === 'idle' ? { status: 'cancelled', message: 'Cancelled; nothing changed.' } : state
    case 'done': return state.status === 'applying' ? { status: 'done', message: event.message } : state
    case 'error': return state.status === 'applying' ? { status: 'error', message: event.message } : state
  }
}

export function shouldAutoApply(
  kind: string,
  reg: Pick<WritebackRegistration, 'autoApplyKinds' | 'promptBeforeAuto'>,
): boolean {
  return (reg.autoApplyKinds ?? []).includes(kind) && !reg.promptBeforeAuto?.()
}
