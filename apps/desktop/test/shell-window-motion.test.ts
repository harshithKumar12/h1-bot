import { describe, expect, it } from 'vitest'
import {
  CLOSE_DURATION_MS,
  CLOSE_END,
  OPEN_DURATION_MS,
  OPEN_START,
  TRANSFORM_ORIGIN_Y,
  closeFrame,
  createWindowMotion,
  cubicBezier,
  easeOpen,
  openFrame,
  scaledRect,
  type FrameScheduler,
  type MotionWindow,
  type Rect,
} from '../src/shell/window-motion'

const HOME: Rect = { x: 100, y: 120, width: 1280, height: 800 }

class FakeWindow implements MotionWindow {
  bounds: Rect = { ...HOME }
  visible = false
  opacity = 1
  maximized = false
  fullscreen = false
  readonly calls: string[] = []

  isVisible(): boolean {
    return this.visible
  }
  show(): void {
    this.visible = true
    this.calls.push('show')
  }
  focus(): void {
    this.calls.push('focus')
  }
  hide(): void {
    this.visible = false
    this.calls.push('hide')
  }
  close(): void {
    this.visible = false
  }
  setOpacity(value: number): void {
    this.opacity = value
    this.calls.push(`opacity:${value.toFixed(3)}`)
  }
  setBounds(bounds: Rect): void {
    this.bounds = bounds
    this.calls.push('bounds')
  }
  getBounds(): Rect {
    return this.bounds
  }
  isMaximized(): boolean {
    return this.maximized
  }
  isFullScreen(): boolean {
    return this.fullscreen
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

class ManualScheduler implements FrameScheduler {
  private time = 0
  private nextId = 1
  private frames: Array<{ id: number; callback: (now: number) => void }> = []

  now(): number {
    return this.time
  }
  requestFrame(callback: (now: number) => void): number {
    const id = this.nextId++
    this.frames.push({ id, callback })
    return id
  }
  cancelFrame(handle: number): void {
    this.frames = this.frames.filter((frame) => frame.id !== handle)
  }
  async advance(ms: number, stepMs = 16): Promise<void> {
    const end = this.time + ms
    while (this.time < end) {
      this.time = Math.min(end, this.time + stepMs)
      const due = this.frames
      this.frames = []
      for (const frame of due) frame.callback(this.time)
      await flush()
    }
  }
  get pending(): number {
    return this.frames.length
  }
}

function harness(options: { reducedMotion?: boolean | (() => boolean) } = {}) {
  const window = new FakeWindow()
  const scheduler = new ManualScheduler()
  const motion = createWindowMotion({ window, scheduler, ...options })
  return { window, scheduler, motion }
}

describe('native window motion (D5)', () => {
  it('applies the first frame before showing the window', async () => {
    const { window, scheduler, motion } = harness()
    const done = motion.reveal()

    expect(window.visible).toBe(true)
    // bounds and opacity must be set before `show`, or the first paint is a
    // full-size opaque flash.
    expect(window.calls.slice(0, 3)).toEqual(['bounds', 'opacity:0.000', 'show'])
    expect(window.bounds).toEqual(scaledRect(HOME, OPEN_START.scale, OPEN_START.offsetY))

    await scheduler.advance(OPEN_DURATION_MS + 32)
    await done
  })

  it('lands exactly on the home bounds and becomes fully opaque', async () => {
    const { window, scheduler, motion } = harness()
    const done = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await done

    expect(window.bounds).toEqual(HOME)
    expect(window.opacity).toBe(1)
    expect(window.visible).toBe(true)
    expect(window.calls.at(-1)).toBe('focus')
  })

  it('never grows to more than the home size during the open', async () => {
    const { window, scheduler, motion } = harness()
    const done = motion.reveal()
    const widths: number[] = []
    for (let i = 0; i < 30; i++) {
      await scheduler.advance(16)
      widths.push(window.bounds.width)
    }
    await done
    // oxlint-disable-next-line unicorn/no-array-sort -- sorts a copy for comparison
    const sorted = [...widths].sort((a, b) => a - b)
    expect(widths).toEqual(sorted)
    expect(Math.max(...widths)).toBeLessThanOrEqual(HOME.width)
  })

  it('hides only after the close animation has run', async () => {
    const { window, scheduler, motion } = harness()
    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open
    window.calls.length = 0

    const close = motion.dismiss()
    await scheduler.advance(CLOSE_DURATION_MS - 48)
    expect(window.visible).toBe(true)

    await scheduler.advance(64)
    await close
    expect(window.visible).toBe(false)
    expect(window.calls).toContain('hide')
    // Left ready for the next reveal, not at zero opacity.
    expect(window.opacity).toBe(1)
    expect(window.bounds).toEqual(HOME)
  })

  it('cuts straight to the end state under reduced motion', async () => {
    const { window, scheduler, motion } = harness({ reducedMotion: true })
    await motion.reveal()
    expect(window.calls.filter((call) => call === 'bounds')).toHaveLength(0)
    expect(window.visible).toBe(true)
    expect(window.opacity).toBe(1)

    window.calls.length = 0
    await motion.dismiss()
    expect(window.visible).toBe(false)
    expect(window.calls).toEqual(['hide'])
    expect(scheduler.pending).toBe(0)
  })

  it('reads reduced motion per animation, not once at startup', async () => {
    let reduced = false
    const { window, scheduler, motion } = harness({ reducedMotion: () => reduced })

    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    reduced = true
    window.calls.length = 0
    await motion.dismiss()
    expect(window.visible).toBe(false)
    expect(window.calls).toEqual(['hide'])
  })

  it('restores the full size when a close is interrupted by a reopen', async () => {
    const { window, scheduler, motion } = harness()
    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    const close = motion.dismiss()
    await scheduler.advance(96)
    expect(window.bounds.width).toBeLessThan(HOME.width)

    const reopen = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await Promise.all([close, reopen])

    expect(window.visible).toBe(true)
    expect(window.bounds).toEqual(HOME)
    expect(window.opacity).toBe(1)
  })

  it('does not hide the window after a reveal superseded the close', async () => {
    const { window, scheduler, motion } = harness()
    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    const close = motion.dismiss()
    await scheduler.advance(80)
    const reopen = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await Promise.all([close, reopen])

    // The superseded close must not run its `hide()` on completion.
    expect(window.visible).toBe(true)
  })

  it('only focuses an already visible, idle window (reactivation)', async () => {
    const { window, scheduler, motion } = harness()
    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    window.calls.length = 0
    await motion.reveal()
    expect(window.calls).toEqual(['opacity:1.000', 'focus'])
    expect(window.bounds).toEqual(HOME)
  })

  it('remembers a user resize as the next animation target', async () => {
    const { window, scheduler, motion } = harness()
    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    const resized: Rect = { x: 40, y: 60, width: 1000, height: 640 }
    window.bounds = resized
    motion.rememberBounds()

    const close = motion.dismiss()
    await scheduler.advance(CLOSE_DURATION_MS + 32)
    await close
    expect(window.bounds).toEqual(resized)
  })

  it('animates opacity but not size for a maximized window', async () => {
    const { window, scheduler, motion } = harness()
    window.maximized = true
    window.bounds = { x: 0, y: 0, width: 1920, height: 1080 }

    const open = motion.reveal()
    await scheduler.advance(OPEN_DURATION_MS + 32)
    await open

    expect(window.bounds).toEqual({ x: 0, y: 0, width: 1920, height: 1080 })
    expect(window.opacity).toBe(1)
  })

  it('ignores dismiss on a hidden window', async () => {
    const { window, scheduler, motion } = harness()
    await motion.dismiss()
    expect(window.visible).toBe(false)
    expect(scheduler.pending).toBe(0)
  })
})

describe('window motion geometry', () => {
  it('scales around the CSS transform origin, not the geometric centre', () => {
    expect(
      scaledRect({ x: 100, y: 200, width: 1000, height: 800 }, 0.5, 0),
    ).toEqual({
      x: 350,
      y: Math.round(200 + (800 - 400) * TRANSFORM_ORIGIN_Y),
      width: 500,
      height: 400,
    })
  })

  it('starts the open at the CSS from-frame and ends at the window', () => {
    const first = openFrame(HOME, 0)
    expect(first.opacity).toBe(0)
    expect(first.bounds).toEqual(scaledRect(HOME, OPEN_START.scale, OPEN_START.offsetY))
    expect(openFrame(HOME, 1)).toEqual({ opacity: 1, bounds: HOME })
  })

  it('ends the close at the CSS to-frame and starts at the window', () => {
    const last = closeFrame(HOME, 1)
    expect(last.opacity).toBe(0)
    expect(last.bounds).toEqual(scaledRect(HOME, CLOSE_END.scale, CLOSE_END.offsetY))
    expect(closeFrame(HOME, 0)).toEqual({ opacity: 1, bounds: HOME })
  })

  it('solves cubic bezier endpoints and stays monotonic', () => {
    const curve = cubicBezier(0.2, 0.7, 0.2, 1)
    expect(curve(0)).toBe(0)
    expect(curve(1)).toBe(1)
    let previous = 0
    for (let t = 0; t <= 1; t += 0.05) {
      const value = curve(t)
      expect(value).toBeGreaterThanOrEqual(previous - 1e-9)
      previous = value
    }
    // The open curve is a strong ease-out: most of the distance is covered early.
    expect(easeOpen(0.25)).toBeGreaterThan(0.5)
  })
})
