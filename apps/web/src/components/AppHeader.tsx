import { useState } from 'react'
import './AppHeader.css'
import { Logo } from './Logo'
import { NavPill } from './NavPill'
import { MenuSheet } from './MenuSheet'
import { MenuIcon, PersonIcon } from './icons'
import { hrefFor } from '../router'
import type { NavKey } from '../content/navigation'

export interface Props {
  /** Which nav item to mark current, or null for pages outside the nav. */
  readonly active?: NavKey | null
  /** Signed-in accounts see "Account" on the round person button. */
  readonly signedIn?: boolean
  /** Glass surfaces over the scene; flat surfaces on the maroon pages. */
  readonly overScene?: boolean
}

/**
 * Logo top-left, nav pill top-centre, person and menu buttons top-right
 * (design.md §6). Under 900px the pill is replaced by the menu sheet.
 */
export function AppHeader({ active = null, signedIn = false, overScene = false }: Props) {
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <header className={overScene ? 'app-header app-header--scene' : 'app-header'} role="banner">
      <a className="app-header__brand" href={hrefFor('home')} aria-label="H1Bot home">
        <Logo height={28} />
      </a>

      <NavPill active={active} className="app-header__nav" />

      <div className="app-header__controls">
        <a
          className="app-header__round app-header__round--solid"
          href={signedIn ? hrefFor('account') : hrefFor('signin')}
          aria-label={signedIn ? 'Account' : 'Sign in'}
        >
          <PersonIcon size={20} />
        </a>
        <button
          className="app-header__round app-header__round--glass glass"
          type="button"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <MenuIcon size={20} />
        </button>
      </div>

      <MenuSheet open={menuOpen} active={active} onClose={() => setMenuOpen(false)} />
    </header>
  )
}
