/**
 * Browser driver (X4). One isolated browser session per bot plus a small,
 * explicit action vocabulary. Every action is a tool call: it passes the
 * permission engine and human approval before it reaches this port, and the
 * driver never runs a script the caller supplied.
 */
export interface BrowserElement {
  /** Stable handle for this snapshot; actions refer to it, not to CSS. */
  readonly ref: string
  readonly role: string
  readonly name?: string
  readonly tag?: string
}

export interface BrowserSnapshot {
  readonly sessionId: string
  readonly url: string
  readonly title: string
  /** Visible text of the page, already trimmed for the model. */
  readonly text: string
  readonly elements: readonly BrowserElement[]
  readonly at: number
}

export type BrowserAction =
  | { readonly kind: 'navigate'; readonly url: string }
  | { readonly kind: 'click'; readonly ref: string }
  | { readonly kind: 'type'; readonly ref: string; readonly text: string }
  | { readonly kind: 'press'; readonly key: string }
  | { readonly kind: 'scroll'; readonly dy: number }
  | { readonly kind: 'wait'; readonly ms: number }

export interface BrowserOpenOptions {
  /** Hosts the session may reach; anything else is refused by the driver. */
  readonly allowedHosts?: readonly string[]
  readonly headless?: boolean
  readonly viewport?: { readonly width: number; readonly height: number }
}

export interface BrowserScreenshot {
  readonly sessionId: string
  readonly mimeType: 'image/png'
  /** Base64, no data-URL prefix. */
  readonly data: string
  readonly byteLength: number
  readonly at: number
}

/**
 * open → read/act/screenshot → close.
 *
 * `open` returns the first snapshot so a caller never guesses at page state.
 * `close` is idempotent; a crashed session is reported as `null` by `read`.
 */
export interface BrowserDriverPort {
  open(options?: BrowserOpenOptions): Promise<BrowserSnapshot>
  read(sessionId: string): Promise<BrowserSnapshot | null>
  act(sessionId: string, action: BrowserAction): Promise<BrowserSnapshot>
  screenshot(sessionId: string): Promise<BrowserScreenshot>
  close(sessionId: string): Promise<void>
}
