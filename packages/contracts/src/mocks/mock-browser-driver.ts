import type {
  BrowserAction,
  BrowserDriverPort,
  BrowserOpenOptions,
  BrowserScreenshot,
  BrowserSnapshot,
} from '../index.js'

export interface InMemoryBrowserDriverOptions {
  readonly now?: () => number
  /** Default host allowlist for every session. */
  readonly allowedHosts?: readonly string[]
  /** Override the title/text/elements a navigation reports. */
  readonly page?: (url: string) => Partial<Pick<BrowserSnapshot, 'title' | 'text' | 'elements'>>
}

interface Session {
  readonly allowedHosts: readonly string[] | undefined
  snapshot: BrowserSnapshot
}

export interface BrowserActionRecord {
  readonly sessionId: string
  readonly action: BrowserAction
  readonly at: number
}

function hostAllowed(host: string, allowed: readonly string[] | undefined): boolean {
  if (allowed === undefined) return true
  return allowed.some((entry) => host === entry || host.endsWith(`.${entry}`))
}

/**
 * Contract mock (X4). No real browser: navigation updates a synthetic snapshot,
 * an unknown element ref fails instead of guessing, and host allowlists are
 * enforced before a URL is accepted.
 */
export class InMemoryBrowserDriver implements BrowserDriverPort {
  private readonly now: () => number
  private readonly defaultAllowedHosts: readonly string[] | undefined
  private readonly page: (url: string) => Partial<Pick<BrowserSnapshot, 'title' | 'text' | 'elements'>>
  private readonly sessions = new Map<string, Session>()
  private readonly records: BrowserActionRecord[] = []
  private sequence = 0

  constructor(options: InMemoryBrowserDriverOptions = {}) {
    this.now = options.now ?? Date.now
    this.defaultAllowedHosts = options.allowedHosts
    this.page = options.page ?? (() => ({}))
  }

  async open(options: BrowserOpenOptions = {}): Promise<BrowserSnapshot> {
    const sessionId = `browser_${(this.sequence += 1)}`
    const at = this.now()
    const snapshot: BrowserSnapshot = {
      sessionId,
      url: 'about:blank',
      title: '',
      text: '',
      elements: [],
      at,
    }
    this.sessions.set(sessionId, {
      allowedHosts: options.allowedHosts ?? this.defaultAllowedHosts,
      snapshot,
    })
    return snapshot
  }

  async read(sessionId: string): Promise<BrowserSnapshot | null> {
    return this.sessions.get(sessionId)?.snapshot ?? null
  }

  async act(sessionId: string, action: BrowserAction): Promise<BrowserSnapshot> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw new Error('browser_session_missing')
    const at = this.now()

    switch (action.kind) {
      case 'navigate': {
        let host: string
        try {
          host = new URL(action.url).hostname
        } catch {
          throw new Error('browser_url_invalid')
        }
        if (!hostAllowed(host, session.allowedHosts)) {
          throw new Error('browser_host_not_allowed')
        }
        const page = this.page(action.url)
        session.snapshot = {
          sessionId,
          url: action.url,
          title: page.title ?? host,
          text: page.text ?? '',
          elements: page.elements ?? [],
          at,
        }
        this.records.push({ sessionId, action, at })
        return session.snapshot
      }
      case 'click':
      case 'type': {
        const found = session.snapshot.elements.some((element) => element.ref === action.ref)
        if (!found) throw new Error('browser_ref_missing')
        session.snapshot = { ...session.snapshot, at }
        this.records.push({ sessionId, action, at })
        return session.snapshot
      }
      case 'press':
      case 'scroll':
      case 'wait':
        session.snapshot = { ...session.snapshot, at }
        this.records.push({ sessionId, action, at })
        return session.snapshot
    }
  }

  async screenshot(sessionId: string): Promise<BrowserScreenshot> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw new Error('browser_session_missing')
    const at = this.now()
    const bytes = Buffer.from(`png:${sessionId}:${at}`)
    return {
      sessionId,
      mimeType: 'image/png',
      data: bytes.toString('base64'),
      byteLength: bytes.byteLength,
      at,
    }
  }

  async close(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId)
  }

  /** Test hook: every action this driver accepted, oldest first. */
  history(): readonly BrowserActionRecord[] {
    return [...this.records]
  }
}
