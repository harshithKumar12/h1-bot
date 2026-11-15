/**
 * Per-session browser take-over (X4/FB7).
 *
 * A take-over is a lease, not a mode flag: one holder at a time, a hand-back
 * only by that holder, and every change is observable. While a lease is held,
 * agent actions are refused with `browser_takeover_active`; screenshots and the
 * live view stay available so the app can still show what the human is doing.
 *
 * This is deliberately separate from the task-level take-over in
 * `packages/runtime`: that one pauses a durable task, this one owns a browser
 * window. A caller may combine them, but neither depends on the other.
 */

export interface BrowserTakeoverHolder {
  readonly id: string
  readonly kind: 'user' | 'agent'
  readonly label?: string
}

export interface BrowserTakeoverState {
  readonly sessionId: string
  readonly holder: BrowserTakeoverHolder
  readonly since: number
}

export type BrowserTakeoverListener = (state: BrowserTakeoverState | null) => void

export class BrowserTakeoverController {
  private readonly leases = new Map<string, BrowserTakeoverState>()
  private readonly listeners = new Set<BrowserTakeoverListener>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  begin(sessionId: string, holder: BrowserTakeoverHolder): BrowserTakeoverState {
    const current = this.leases.get(sessionId)
    if (current !== undefined) {
      throw new BrowserTakeoverError(
        'browser_takeover_already_held',
        'Someone already has control of this browser session',
        current.holder.id,
      )
    }
    const state: BrowserTakeoverState = { sessionId, holder, since: this.now() }
    this.leases.set(sessionId, state)
    this.emit(state)
    return state
  }

  end(sessionId: string, holder: BrowserTakeoverHolder): void {
    const current = this.leases.get(sessionId)
    if (current === undefined) {
      throw new BrowserTakeoverError(
        'browser_takeover_not_held',
        'No one has control of this browser session',
      )
    }
    if (current.holder.id !== holder.id) {
      throw new BrowserTakeoverError(
        'browser_takeover_not_held',
        'Only the person holding control can hand it back',
        current.holder.id,
      )
    }
    this.leases.delete(sessionId)
    this.emit(null)
  }

  /** Release a lease regardless of holder; used when the session closes. */
  clear(sessionId: string): void {
    if (!this.leases.delete(sessionId)) return
    this.emit(null)
  }

  active(sessionId: string): BrowserTakeoverState | null {
    return this.leases.get(sessionId) ?? null
  }

  isActive(sessionId: string): boolean {
    return this.leases.has(sessionId)
  }

  on(listener: BrowserTakeoverListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(state: BrowserTakeoverState | null): void {
    for (const listener of this.listeners) {
      try {
        listener(state)
      } catch {
        // A broken listener never blocks a lease change.
      }
    }
  }
}

export class BrowserTakeoverError extends Error {
  readonly code: 'browser_takeover_active' | 'browser_takeover_not_held' | 'browser_takeover_already_held'
  readonly holderId: string | undefined

  constructor(
    code: 'browser_takeover_active' | 'browser_takeover_not_held' | 'browser_takeover_already_held',
    message: string,
    holderId?: string,
  ) {
    super(message)
    this.name = 'BrowserTakeoverError'
    this.code = code
    this.holderId = holderId
  }
}
