import { useCallback, useEffect, useState } from 'react'
import type {
  BotRecord,
  BrowserFrameRecord,
  BrowserStatusRecord,
  DesktopBackend,
} from '../../data/types'

/**
 * Browser tab (FB7).
 *
 * The panel is a viewer and a take-over control, not a second UI for the page:
 * frames come from the bot's own isolated Chromium over SSE, and the human
 * takes control in that window. While the lease is held the bot's actions are
 * refused by the driver, and this panel says so.
 */
export interface BrowserPanelProps {
  readonly bot: BotRecord
  readonly backend?: DesktopBackend
  readonly onNotify?: (message: string, tone?: 'success' | 'error') => void
}

const HOLDER = { id: 'local-user', kind: 'user', label: 'This window' } as const

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty__title">{title}</p>
      <p className="pane-empty__text">{text}</p>
    </div>
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : 'The browser did not answer.'
}

export function BrowserPanel({ bot, backend, onNotify }: BrowserPanelProps) {
  const [status, setStatus] = useState<BrowserStatusRecord | null>(null)
  const [frame, setFrame] = useState<BrowserFrameRecord | null>(null)
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const wired = backend?.browserStatus !== undefined
  const loadStatus = useCallback(async () => {
    if (backend?.browserStatus === undefined) return
    try {
      const next = await backend.browserStatus(bot.id)
      setStatus(next)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }, [backend, bot.id])

  useEffect(() => {
    setStatus(null)
    setFrame(null)
    setError(null)
    void loadStatus()
  }, [loadStatus])

  const session = status?.session ?? null
  const sessionId = session?.sessionId

  useEffect(() => {
    if (sessionId === undefined || backend?.subscribeBrowser === undefined) return
    const off = backend.subscribeBrowser(bot.id, (next) => setFrame(next))
    // Paint the current page immediately instead of waiting a frame interval.
    if (backend.browserScreenshot !== undefined) {
      void backend
        .browserScreenshot(bot.id)
        .then((shot) => {
          setFrame((current) =>
            current ?? { ...shot, url: '', title: '' },
          )
        })
        .catch(() => undefined)
    }
    return off
  }, [backend, bot.id, sessionId])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const open = (): void => {
    if (backend?.browserOpen === undefined) return
    void run(async () => {
      const record = await backend.browserOpen?.(bot.id, address.trim() === '' ? undefined : address.trim())
      if (record === undefined) return
      setStatus({ enabled: true, session: record })
      onNotify?.('Browser started')
    })
  }

  const close = (): void => {
    if (backend?.browserClose === undefined) return
    void run(async () => {
      await backend.browserClose?.(bot.id)
      setStatus({ enabled: true, session: null })
      setFrame(null)
    })
  }

  const takeOver = (): void => {
    if (backend?.browserBeginTakeover === undefined) return
    void run(async () => {
      const lease = await backend.browserBeginTakeover?.(bot.id, HOLDER)
      if (lease === undefined) return
      setStatus((previous) =>
        previous?.session === null || previous === null
          ? previous
          : { ...previous, session: { ...previous.session, takeover: lease } },
      )
      onNotify?.('You are in control of the browser now')
    })
  }

  const handBack = (): void => {
    if (backend?.browserEndTakeover === undefined) return
    void run(async () => {
      await backend.browserEndTakeover?.(bot.id, HOLDER)
      setStatus((previous) =>
        previous?.session === null || previous === null
          ? previous
          : { ...previous, session: { ...previous.session, takeover: null } },
      )
      onNotify?.('Browser handed back to the bot')
    })
  }

  if (!wired) {
    return (
      <Empty
        title="Browser control is not wired"
        text="This build's local runtime does not expose the browser routes yet."
      />
    )
  }

  if (status === null) {
    return error === null ? (
      <p className="panel__label">Loading browser…</p>
    ) : (
      <Empty title="Could not read the browser" text={error} />
    )
  }

  if (!status.enabled) {
    return (
      <Empty
        title="Browser control is off"
        text="This build has the browser driver switched off. Turn on the browser-driver flag to start a session."
      />
    )
  }

  if (session === null) {
    return (
      <section className="panel__section" aria-labelledby="browser-start">
        <h3 id="browser-start" className="panel__subhead">
          Browser
        </h3>
        <p className="panel__label">
          This bot browses in its own profile. It never shares cookies or logins with your browser.
        </p>
        <label className="panel__label" htmlFor="browser-address">
          Page address
        </label>
        <input
          id="browser-address"
          type="text"
          value={address}
          placeholder="https://example.com"
          onChange={(event) => setAddress(event.target.value)}
        />
        <div className="browser-controls">
          <button type="button" className="btn btn--glass btn--sm" disabled={busy} onClick={open}>
            Open browser
          </button>
        </div>
        {error === null ? null : (
          <p role="alert" className="panel__label">
            {error}
          </p>
        )}
      </section>
    )
  }

  const locked = session.takeover !== null
  const pageLabel = session.title.trim() === '' ? session.url : `${session.title} — ${session.url}`

  return (
    <section className="panel__section" aria-labelledby="browser-live">
      <h3 id="browser-live" className="panel__subhead">
        Live session
      </h3>
      <div className="browser-view" data-locked={locked ? 'true' : 'false'}>
        {frame === null ? (
          <p className="panel__label">Waiting for the first frame…</p>
        ) : (
          <img
            className="browser-view__frame"
            src={`data:image/png;base64,${frame.data}`}
            alt="Live browser view"
          />
        )}
      </div>
      <p className="panel__label">{pageLabel}</p>

      {locked ? (
        <div className="browser-banner" role="status" aria-label="Take-over active">
          <strong>You are in control</strong>
          <span>The bot cannot act on this page until you hand it back.</span>
        </div>
      ) : null}

      <div className="browser-controls">
        {locked ? (
          <button type="button" className="btn btn--glass btn--sm" disabled={busy} onClick={handBack}>
            Hand back
          </button>
        ) : (
          <button type="button" className="btn btn--glass btn--sm" disabled={busy} onClick={takeOver}>
            Take over
          </button>
        )}
        <button type="button" className="btn btn--glass btn--sm" disabled={busy} onClick={close}>
          Close session
        </button>
      </div>
      {error === null ? null : (
        <p role="alert" className="panel__label">
          {error}
        </p>
      )}
    </section>
  )
}
