import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { usePrefersReducedMotion } from '../../lib/motion'
import { currentPlatform, devToolsEnabled } from '../../lib/platform'
import { getNativeBridge, readNativeWindowControls } from '../../shell/native-window'
import { Logo } from '../ui/Logo'
import { Icon } from '../ui/Icon'

export interface WindowControls {
  readonly close: () => void
  readonly minimize: () => void
  readonly restore: () => void
  readonly toggleMaximize: () => void
  readonly minimized: boolean
  readonly maximized: boolean
}

export interface Props {
  readonly children: (controls: WindowControls) => ReactNode
  readonly title?: string
  /** Test seam; production reads H1BOT_DEV_TOOLS only. */
  readonly devTools?: boolean
}

type Motion = 'opening' | 'idle' | 'closing'
type ChromeMode = 'mac' | 'native' | 'fallback'

/**
 * Window moment (D5) and the platform chrome (design-desktop §4).
 *
 * The shell creates the window. On macOS the native traffic lights are used and
 * the renderer draws nothing. On Windows a shell that reports
 * `nativeWindowControls` keeps its native caption buttons and the renderer only
 * reserves their space; without that flag the renderer draws plain white glyph
 * buttons so the window can still be closed (hard requirement 2).
 *
 * Motion is transform/opacity only and is removed under prefers-reduced-motion.
 */
export function WindowShell({ children, title = 'H1bot', devTools }: Props) {
  const reduced = usePrefersReducedMotion()
  const bridge = useMemo(() => getNativeBridge(), [])
  const chrome = useMemo<ChromeMode>(() => {
    const platform = currentPlatform()
    if (platform === 'mac') return 'mac'
    return readNativeWindowControls(bridge) ? 'native' : 'fallback'
  }, [bridge])
  const showDevRail = import.meta.env.DEV && (devTools ?? devToolsEnabled())
  const [motion, setMotion] = useState<Motion>(() =>
    bridge !== null || reduced ? 'idle' : 'opening',
  )
  const [closed, setClosed] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    document.title = title
  }, [title])

  useEffect(() => {
    if (bridge === null) return
    const offClose = bridge.window.onCloseRequested(() => bridge.window.confirmClose())
    const offMaximized = bridge.window.onMaximized((value) => setMaximized(value))
    return () => {
      offClose()
      offMaximized()
    }
  }, [bridge])

  useEffect(() => {
    if (motion !== 'opening') return
    const timer = window.setTimeout(() => setMotion('idle'), 460)
    return () => window.clearTimeout(timer)
  }, [motion])

  useEffect(() => {
    if (motion !== 'closing') return
    const timer = window.setTimeout(() => setClosed(true), 320)
    return () => window.clearTimeout(timer)
  }, [motion])

  const close = (): void => {
    if (bridge !== null) {
      // The shell animates and hides the real window; there is no surface left
      // to shrink, so the in-window close state must not also run.
      bridge.window.dismiss()
      return
    }
    if (reduced) {
      setClosed(true)
      return
    }
    setMotion('closing')
  }

  const reopen = (): void => {
    if (bridge !== null) {
      setClosed(false)
      bridge.window.reveal()
      return
    }
    setClosed(false)
    setMotion(reduced ? 'idle' : 'opening')
  }

  if (closed) {
    return (
      <div className="stage stage--closed">
        <div className="closed-card">
          <Logo size="md" />
          <h1 className="closed-card__title">{title} is closed</h1>
          <p className="closed-card__text">Your bots and task history stay on this computer.</p>
          <button type="button" className="btn btn--primary" onClick={reopen}>
            Reopen window
          </button>
        </div>
      </div>
    )
  }

  const controls: WindowControls = {
    close,
    minimize: () => {
      if (bridge !== null) {
        bridge.window.minimize()
        return
      }
      setMinimized(true)
    },
    restore: () => setMinimized(false),
    toggleMaximize: () => {
      if (bridge !== null) {
        bridge.window.toggleMaximize()
        return
      }
      setMaximized((value) => !value)
    },
    minimized,
    maximized,
  }

  return (
    <div className={`stage${maximized ? ' stage--maximized' : ''}`}>
      <div
        className={`window${maximized ? ' window--maximized' : ''}${minimized ? ' window--minimized' : ''}`}
        data-motion={motion}
        data-window-controls={chrome}
        aria-label={`${title} window`}
      >
        <div className="window__chrome">
          {chrome === 'fallback' ? (
            <div className="window__buttons" role="group" aria-label="Window controls">
              <button
                type="button"
                className="window__button"
                onClick={controls.minimize}
                aria-label="Minimize window"
                title="Minimize window"
              >
                <Icon name="minimize" size={12} />
              </button>
              <button
                type="button"
                className="window__button"
                onClick={controls.toggleMaximize}
                aria-label={controls.maximized ? 'Restore window size' : 'Maximize window'}
                aria-pressed={controls.maximized}
                title={controls.maximized ? 'Restore window size' : 'Maximize window'}
              >
                <Icon name={controls.maximized ? 'restore' : 'maximize'} size={11} />
              </button>
              <button
                type="button"
                className="window__button window__button--close"
                onClick={controls.close}
                aria-label="Close window"
                title="Close window"
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ) : null}
        </div>

        <div className="window__content">{children(controls)}</div>
        {minimized ? (
          <button type="button" className="window__restore btn btn--primary" onClick={controls.restore}>
            <Icon name="maximize" size={16} />
            Restore window
          </button>
        ) : null}
      </div>
      {showDevRail ? (
        <div className="dev-rail" aria-label="Developer window-motion preview">
          <span className="dev-rail__label">Motion preview</span>
          <button
            type="button"
            className="dev-rail__button"
            onClick={() => setMotion('opening')}
            disabled={motion !== 'idle'}
          >
            Replay open animation
          </button>
          <button
            type="button"
            className="dev-rail__button"
            onClick={close}
            disabled={motion !== 'idle'}
          >
            Replay close animation
          </button>
        </div>
      ) : null}
    </div>
  )
}
