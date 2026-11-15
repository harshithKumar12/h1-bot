/**
 * Computer driver (X4/M2): the operating-system desktop, for work that has no
 * API. Coordinates are screen pixels in the driver's own reported space. As
 * with the browser driver, each action is a tool call gated by the permission
 * engine, and a human take-over stops all further actions.
 */
export interface ComputerScreen {
  readonly width: number
  readonly height: number
  /** Device pixel ratio; coordinates are always in CSS pixels. */
  readonly scale: number
  readonly at: number
}

export interface ComputerScreenshot {
  readonly mimeType: 'image/png'
  /** Base64, no data-URL prefix. */
  readonly data: string
  readonly byteLength: number
  readonly screen: ComputerScreen
}

export type ComputerAction =
  | {
      readonly kind: 'click'
      readonly x: number
      readonly y: number
      readonly button?: 'left' | 'right' | 'middle'
    }
  | { readonly kind: 'move'; readonly x: number; readonly y: number }
  | { readonly kind: 'type'; readonly text: string }
  /** Key combination, e.g. `ctrl+s` or `Return`. */
  | { readonly kind: 'key'; readonly keys: string }
  | { readonly kind: 'scroll'; readonly dy: number; readonly x?: number; readonly y?: number }
  | { readonly kind: 'wait'; readonly ms: number }

export interface ComputerDriverPort {
  screen(): Promise<ComputerScreen>
  screenshot(): Promise<ComputerScreenshot>
  /** Performs one action and returns the screen state afterwards. */
  act(action: ComputerAction): Promise<ComputerScreen>
  /** Ends the session; later actions fail until a new one is started. */
  stop(): Promise<void>
}
