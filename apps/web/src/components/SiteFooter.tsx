import './SiteFooter.css'
import { Logo } from './Logo'
import { FOOTER_LINKS } from '../content/navigation'
import { hrefFor } from '../router'

export interface Props {
  /** Shown on the maroon pages so the footer sits on the same gradient. */
  readonly compact?: boolean
}

const UPSTREAM = 'https://github.com/anomalyco/opencode'

/**
 * Footer (design.md §7.4): logo, the same links as the nav plus Docs and Sign in,
 * the upstream attribution for the open-source base, and a copyright line.
 */
export function SiteFooter({ compact = false }: Props) {
  return (
    <footer
      className={compact ? 'site-footer site-footer--compact' : 'site-footer'}
      role="contentinfo"
    >
      <div className="site-footer__inner">
        <div className="site-footer__brand">
          <a href={hrefFor('home')} aria-label="H1Bot home">
            <Logo height={24} />
          </a>
          <p className="site-footer__tagline">
            AI agents that keep working, on your own computer and your own key.
          </p>
        </div>

        <nav className="site-footer__nav" aria-label="Footer">
          <ul className="site-footer__links">
            {FOOTER_LINKS.map((link) => (
              <li key={link.href}>
                <a className="site-footer__link" href={link.href}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <div className="site-footer__base">
        <p className="site-footer__attribution">
          Built on the open-source{' '}
          <a
            className="site-footer__inline-link"
            href={UPSTREAM}
            rel="noreferrer noopener"
            target="_blank"
          >
            OpenCode project
          </a>
          . H1Bot is not affiliated with its maintainers.
        </p>
        <p className="site-footer__copy">© {new Date().getFullYear()} H1Bot</p>
      </div>
    </footer>
  )
}
