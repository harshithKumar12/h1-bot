import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { usePrefersReducedMotion } from '../../lib/motion'
import { getNativeBridge } from '../../shell/native-window'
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
}

type Motion = 'opening' | 'idle' | 'closing'

/**
 * The Mac-style window moment (D5): the frame scales and fades in on open and
 * back out on close. Motion is transform/opacity only and is removed entirely
 * under prefers-reduced-motion (design.md §8, B9).
 *
 * In the packaged app the shell animates the real OS window (S9) and this
 * component drives it through the preload bridge; the CSS animation is the
 * fallback for the browser dev server and tests, where no bridge exists.
 */
export function WindowShell({ children, title = 'H1Bot' }: Props) {
  const reduced = usePrefersReducedMotion()
  const bridge = useMemo(() => getNativeBridge(), [])
  const [motion, setMotion] = useState<Motion>(() =>
    bridge !== null || reduced ? 'idle' : 'opening',
  )
  const [closed, setClosed] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [maximized, setMaximized] = useState(false)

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
        aria-label={`${title} window`}
      >
        <div className="window__content">{children(controls)}</div>
        {minimized ? (
          <button type="button" className="window__restore btn btn--primary" onClick={controls.restore}>
            <Icon name="maximize" size={16} />
            Restore window
          </button>
        ) : null}
      </div>
      {import.meta.env.DEV ? (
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
