import type {
  ComputerAction,
  ComputerDriverPort,
  ComputerScreen,
  ComputerScreenshot,
} from '../index.js'

export interface InMemoryComputerDriverOptions {
  readonly now?: () => number
  readonly screen?: Pick<ComputerScreen, 'width' | 'height' | 'scale'>
}

const DEFAULT_SCREEN = { width: 1920, height: 1080, scale: 1 } as const

/**
 * Contract mock (X4/M2). It models one screen and refuses out-of-bounds clicks
 * instead of clamping them; `stop` ends the session and every later call fails.
 */
export class InMemoryComputerDriver implements ComputerDriverPort {
  private readonly now: () => number
  private readonly screenSize: Pick<ComputerScreen, 'width' | 'height' | 'scale'>
  private readonly applied: ComputerAction[] = []
  private stopped = false

  constructor(options: InMemoryComputerDriverOptions = {}) {
    this.now = options.now ?? Date.now
    this.screenSize = options.screen ?? DEFAULT_SCREEN
  }

  async screen(): Promise<ComputerScreen> {
    this.assertRunning()
    return {
      width: this.screenSize.width,
      height: this.screenSize.height,
      scale: this.screenSize.scale,
      at: this.now(),
    }
  }

  async screenshot(): Promise<ComputerScreenshot> {
    this.assertRunning()
    const screen = await this.screen()
    const bytes = Buffer.from(`screen:${screen.width}x${screen.height}@${screen.at}`)
    return {
      mimeType: 'image/png',
      data: bytes.toString('base64'),
      byteLength: bytes.byteLength,
      screen,
    }
  }

  async act(action: ComputerAction): Promise<ComputerScreen> {
    this.assertRunning()
    if (action.kind === 'click' || action.kind === 'move') {
      if (
        !Number.isFinite(action.x) ||
        !Number.isFinite(action.y) ||
        action.x < 0 ||
        action.y < 0 ||
        action.x >= this.screenSize.width ||
        action.y >= this.screenSize.height
      ) {
        throw new Error('computer_coordinate_out_of_bounds')
      }
    }
    this.applied.push(action)
    return this.screen()
  }

  async stop(): Promise<void> {
    this.stopped = true
  }

  /** Test hook: accepted actions, oldest first. */
  actions(): readonly ComputerAction[] {
    return [...this.applied]
  }

  private assertRunning(): void {
    if (this.stopped) throw new Error('computer_driver_stopped')
  }
}
