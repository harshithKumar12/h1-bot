import { useEffect, useState, type ReactNode } from 'react'
import { usePrefersReducedMotion } from '../../lib/motion'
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
 */
export function WindowShell({ children, title = 'H1Bot' }: Props) {
  const reduced = usePrefersReducedMotion()
  const [motion, setMotion] = useState<Motion>(reduced ? 'idle' : 'opening')
  const [closed, setClosed] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [maximized, setMaximized] = useState(false)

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
    if (reduced) {
      setClosed(true)
      return
    }
    setMotion('closing')
  }

  const reopen = (): void => {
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
          <button type="button" className="btn btn--white" onClick={reopen}>
            Reopen window
          </button>
        </div>
      </div>
    )
  }

  const controls: WindowControls = {
    close,
    minimize: () => setMinimized(true),
    restore: () => setMinimized(false),
    toggleMaximize: () => setMaximized((value) => !value),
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
          <button type="button" className="window__restore btn btn--white" onClick={controls.restore}>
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
