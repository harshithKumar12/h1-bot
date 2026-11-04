import type { ReactNode } from 'react'
import { AppHeader } from './AppHeader'
import { SiteFooter } from './SiteFooter'
import type { NavKey } from '../content/navigation'
import { useSession } from '../session'

export interface Props {
  readonly children: ReactNode
  readonly active?: NavKey | null
  /** Negative top padding for pages that draw their own title block. */
  readonly flush?: boolean
}

/**
 * The shell for every page below the hero: the same maroon gradient, the two
 * blurred blobs the glass refracts, the header and the footer.
 */
export function PageShell({ children, active = null }: Props) {
  const session = useSession()

  return (
    <div className="page">
      <div className="page__glow page__glow--sky" aria-hidden="true" />
      <div className="page__glow page__glow--pink" aria-hidden="true" />
      <div className="page__inner">
        <AppHeader active={active} signedIn={session !== null} />
        {children}
        <SiteFooter compact />
      </div>
    </div>
  )
}
