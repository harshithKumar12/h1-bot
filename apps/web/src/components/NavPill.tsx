import './NavPill.css'
import { DotIcon } from './icons'
import { NAV_ITEMS, type NavKey } from '../content/navigation'

export interface Props {
  /** The nav item for the current page, or null on pages outside the nav. */
  readonly active: NavKey | null
  readonly className?: string
}

/**
 * The floating glass nav pill, top-centre (design.md §6). The active item gets a
 * hot-pink dot and a stronger tint. Collapses into the menu button under 900px,
 * which AppHeader handles.
 */
export function NavPill({ active, className }: Props) {
  return (
    <nav
      className={className ? `nav-pill glass glass--text ${className}` : 'nav-pill glass glass--text'}
      aria-label="Main"
    >
      <ul className="nav-pill__list">
        {NAV_ITEMS.map((item) => {
          const isActive = item.key === active
          return (
            <li key={item.key}>
              <a
                className={isActive ? 'nav-pill__link nav-pill__link--active' : 'nav-pill__link'}
                href={item.href}
                aria-current={isActive ? 'page' : undefined}
              >
                {isActive ? <DotIcon className="nav-pill__dot" /> : null}
                {item.label}
              </a>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
