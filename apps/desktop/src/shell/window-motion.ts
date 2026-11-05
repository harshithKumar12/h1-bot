/**
 * Native window-level open/close animation (D5, shell half).
 *
 * The renderer's CSS animation scales a surface *inside* an already visible
 * native window, so on real launch the OS window snaps in first and the
 * entrance reads as a double animation. This module animates the BrowserWindow
 * itself: it is created hidden, revealed at 94% around its centre and faded up
 * over 460 ms, and dismissed by shrinking to 96% and fading out over 320 ms.
 *
 * Timings, curves, distances and the 46%-height transform origin mirror
 * `window-open` / `window-close` in `src/renderer/styles/app.css`, so the
 * fallback and the native path cannot drift into two different motions.
 * Everything is injected (window, clock, frames) so it is testable without
 * Electron, and reduced motion cuts straight to the final state.
 */

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MotionWindow {
  isVisible(): boolean
  show(): void
  focus(): void
  hide(): void
  close(): void
  setOpacity(opacity: number): void
  setBounds(bounds: Rect): void
  getBounds(): Rect
  isMaximized?(): boolean
  isFullScreen?(): boolean
}

export interface FrameScheduler {
  now(): number
  requestFrame(callback: (now: number) => void): number
  cancelFrame(handle: number): void
}

export const OPEN_DURATION_MS = 460
export const CLOSE_DURATION_MS = 320
/** CSS `transform-origin: 50% 46%` — slightly above centre, under the title bar. */
export const TRANSFORM_ORIGIN_Y = 0.46
/** Matches the `window-open` from-frame in app.css. */
export const OPEN_START = { scale: 0.94, offsetY: 14 } as const
/** Matches the `window-close` to-frame in app.css. */
export const CLOSE_END = { scale: 0.96, offsetY: 10 } as const

/** Solves a CSS cubic-bezier(x1, y1, x2, y2) for a 0..1 time input. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const curveX = (t: number): number => 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3
  const curveY = (t: number): number => 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3
  return (x: number): number => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    // The curves here are monotonic in x; bisection is stable and cheap at 24 iterations.
    let low = 0
    let high = 1
    let t = x
    for (let i = 0; i < 24; i++) {
      t = (low + high) / 2
      if (curveX(t) < x) low = t
      else high = t
    }
    return curveY(t)
  }
}

export const easeOpen = cubicBezier(0.2, 0.7, 0.2, 1)
/** CSS `ease-in` is cubic-bezier(0.42, 0, 1, 1). */
export const easeClose = cubicBezier(0.42, 0, 1, 1)

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))
const lerp = (from: number, to: number, progress: number): number => from + (to - from) * progress

/**
 * Centre-anchored (46% height) scale plus the small slide both keyframes use.
 * x/y are derived from the *unrounded* size so a shrinking window never steps
 * backwards by a pixel.
 */
export function scaledRect(
  target: Rect,
  scale: number,
  offsetY: number,
  anchorY = TRANSFORM_ORIGIN_Y,
): Rect {
  return {
    x: Math.round(target.x + (target.width - target.width * scale) / 2),
    y: Math.round(target.y + (target.height - target.height * scale) * anchorY + offsetY),
    width: Math.max(1, Math.round(target.width * scale)),
    height: Math.max(1, Math.round(target.height * scale)),
  }
}

export interface MotionFrame {
  readonly opacity: number
  readonly bounds: Rect
}

/** One frame of the open animation at eased progress `p` (0 = hidden start). */
export function openFrame(target: Rect, p: number, scalable = true): MotionFrame {
  const eased = easeOpen(clamp01(p))
  return {
    opacity: eased,
    bounds: scalable
      ? scaledRect(target, lerp(OPEN_START.scale, 1, eased), lerp(OPEN_START.offsetY, 0, eased))
      : target,
  }
}

/** One frame of the close animation at eased progress `p` (1 = gone). */
export function closeFrame(target: Rect, p: number, scalable = true): MotionFrame {
  const eased = easeClose(clamp01(p))
  return {
    opacity: 1 - eased,
    bounds: scalable
      ? scaledRect(target, lerp(1, CLOSE_END.scale, eased), lerp(0, CLOSE_END.offsetY, eased))
      : target,
  }
}

export interface WindowMotionOptions {
  readonly window: MotionWindow
  readonly scheduler: FrameScheduler
  /**
   * Current OS setting. Pass a function so a preference changed while the app
   * runs is honoured on the next animation instead of only at window creation.
   */
  readonly reducedMotion?: boolean | (() => boolean)
}

export interface WindowMotion {
  /** Fades and scales the window in, then focuses it. */
  reveal(): Promise<void>
  /** Plays the close animation and hides the window. */
  dismiss(): Promise<void>
  /** Keeps the user's latest size/position as the animation target. */
  rememberBounds(): void
  readonly animating: boolean
}

export function createWindowMotion(options: WindowMotionOptions): WindowMotion {
  const { window, scheduler } = options
  let generation = 0
  let pendingHandle: number | null = null
  let active = 0
  /** Settles the one in-flight animation; used when a newer one supersedes it. */
  let settleActive: ((completed: boolean) => void) | null = null
  /** Full-size bounds to animate towards; survives resize/move and interruption. */
  let home: Rect | null = null

  const reduced = (): boolean =>
    typeof options.reducedMotion === 'function'
      ? options.reducedMotion()
      : options.reducedMotion === true

  const settle = (completed: boolean): void => {
    const resolve = settleActive
    settleActive = null
    if (resolve !== null) {
      active = Math.max(0, active - 1)
      resolve(completed)
    }
  }

  /** Resolves true when this call's animation reached its final frame. */
  const animate = (durationMs: number, frame: (p: number) => MotionFrame): Promise<boolean> => {
    const current = ++generation
    if (pendingHandle !== null) {
      scheduler.cancelFrame(pendingHandle)
      pendingHandle = null
    }
    // A superseded animation resolves as incomplete instead of hanging on its
    // cancelled frame, so its caller can skip its final state (hide/focus).
    settle(false)
    active += 1
    const startedAt = scheduler.now()

    return new Promise<boolean>((resolve) => {
      settleActive = (completed) => {
        active = Math.max(0, active - 1)
        resolve(completed)
      }
      const step = (now: number): void => {
        pendingHandle = null
        if (current !== generation) {
          settle(false)
          return
        }
        const progress = clamp01((now - startedAt) / durationMs)
        const next = frame(progress)
        window.setOpacity(next.opacity)
        window.setBounds(next.bounds)
        if (progress >= 1) {
          settle(true)
          return
        }
        pendingHandle = scheduler.requestFrame(step)
      }
      pendingHandle = scheduler.requestFrame(step)
    })
  }

  return {
    get animating() {
      return active > 0
    },

    rememberBounds() {
      if (active === 0 && window.isVisible()) home = window.getBounds()
    },

    async reveal() {
      // Re-activation (second launch, Dock click) must focus, not replay the
      // entrance: a visible, idle window is already fully revealed.
      if (window.isVisible() && active === 0) {
        home = window.getBounds()
        window.setOpacity(1)
        window.focus()
        return
      }

      if (reduced()) {
        window.setOpacity(1)
        if (!window.isVisible()) window.show()
        window.focus()
        home = window.getBounds()
        return
      }

      // `home` keeps the full size when a close was interrupted mid-flight;
      // getBounds() would otherwise hand us the shrunken frame and permanently
      // shrink the window on the next open.
      const target = home ?? window.getBounds()
      const scalable = !(window.isMaximized?.() ?? false) && !(window.isFullScreen?.() ?? false)
      const first = openFrame(target, 0, scalable)
      // Applied before show(): showing first paints one full-size, fully opaque
      // frame and reads as a flash.
      window.setBounds(first.bounds)
      window.setOpacity(first.opacity)
      if (!window.isVisible()) window.show()

      const completed = await animate(OPEN_DURATION_MS, (p) => openFrame(target, p, scalable))
      if (!completed) return

      home = target
      window.setBounds(target)
      window.setOpacity(1)
      window.focus()
    },

    async dismiss() {
      if (!window.isVisible()) return
      if (reduced()) {
        window.hide()
        return
      }

      const target = home ?? window.getBounds()
      const scalable = !(window.isMaximized?.() ?? false) && !(window.isFullScreen?.() ?? false)
      const completed = await animate(CLOSE_DURATION_MS, (p) => closeFrame(target, p, scalable))
      if (!completed) return

      window.hide()
      // Leave the window ready for the next reveal instead of 0%/96%.
      window.setBounds(target)
      window.setOpacity(1)
    },
  }
}
