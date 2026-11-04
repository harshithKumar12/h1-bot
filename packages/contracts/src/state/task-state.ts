import { FatalError } from '../errors/errors.js'

/**
 * The seven explicit task states (ARCHITECTURE §3, checklist R1).
 * Every state change must be legal per TASK_TRANSITIONS.
 */
export const TASK_STATES = [
  'queued',
  'running',
  'waiting_approval',
  'paused',
  'failed',
  'cancelled',
  'done',
] as const

export type TaskState = (typeof TASK_STATES)[number]

/**
 * Legal transitions.
 * - queued starts, or is cancelled before it ever runs.
 * - running may wait for approval, pause, fail, be cancelled, or finish.
 * - waiting_approval resumes to running, or ends.
 * - paused resumes or ends.
 * - failed is resumable (retry) or terminally cancelled.
 * - cancelled and done are terminal.
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = Object.freeze({
  queued: ['running', 'cancelled'],
  running: ['waiting_approval', 'paused', 'failed', 'cancelled', 'done'],
  waiting_approval: ['running', 'cancelled', 'failed'],
  paused: ['running', 'cancelled', 'failed'],
  failed: ['running', 'cancelled'],
  cancelled: [],
  done: [],
})

export const TERMINAL_TASK_STATES: readonly TaskState[] = Object.freeze(['cancelled', 'done'])

export function isTaskState(value: unknown): value is TaskState {
  return typeof value === 'string' && (TASK_STATES as readonly string[]).includes(value)
}

export function isTerminal(state: TaskState): boolean {
  return TERMINAL_TASK_STATES.includes(state)
}

/** True when moving from -> to is allowed. A no-op move to the same state is false. */
export function canTransition(from: TaskState, to: TaskState): boolean {
  return TASK_TRANSITIONS[from].includes(to)
}

/** Throws FatalError on an illegal transition (programming error, not retryable). */
export function assertTransition(from: TaskState, to: TaskState): void {
  if (!canTransition(from, to)) {
    throw new FatalError(`Illegal task transition ${from} -> ${to}`, { code: 'illegal_task_transition' })
  }
}

export function nextStates(from: TaskState): readonly TaskState[] {
  return TASK_TRANSITIONS[from]
}
