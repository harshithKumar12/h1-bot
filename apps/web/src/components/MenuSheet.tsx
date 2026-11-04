import { useEffect, useRef } from 'react'
import './MenuSheet.css'
import { CloseIcon, ArrowRight } from './icons'
import { NAV_ITEMS, FOOTER_LINKS } from '../content/navigation'
import type { NavKey } from '../content/navigation'

export interface Props {
  readonly open: boolean
  readonly active: NavKey | null
  readonly onClose: () => void
}

/**
 * The full-screen glass sheet behind the round menu button (design.md §6). It is
 * a native modal surface: it traps nothing it does not own, closes on Escape and
 * on any link, and returns focus to the button that opened it.
 */
export function MenuSheet({ open, active, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return

    const previouslyFocused = document.activeElement as HTMLElement | null
    closeRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      )
      if (!focusable || focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      previouslyFocused?.focus()
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="menu-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      ref={dialogRef}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="menu-sheet__inner glass glass--text">
        <div className="menu-sheet__top">
          <p className="menu-sheet__title">Menu</p>
          <button
            className="menu-sheet__close"
            type="button"
            onClick={onClose}
            ref={closeRef}
            aria-label="Close menu"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        <nav aria-label="Menu">
          <ul className="menu-sheet__list">
            {NAV_ITEMS.map((item) => (
              <li key={item.key}>
                <a
                  className="menu-sheet__link"
                  href={item.href}
                  onClick={onClose}
                  aria-current={item.key === active ? 'page' : undefined}
                >
                  <span>{item.label}</span>
                  <ArrowRight size={18} className="menu-sheet__arrow" />
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="menu-sheet__foot">
          <ul className="menu-sheet__foot-list">
            {FOOTER_LINKS.map((link) => (
              <li key={link.href}>
                <a className="menu-sheet__foot-link" href={link.href} onClick={onClose}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
