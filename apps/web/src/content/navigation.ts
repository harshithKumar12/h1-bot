import { hrefFor, type RouteName } from '../router'
import { FEEDBACK_ENABLED } from '../config/feedback'

export type NavKey = 'home' | 'product' | 'how-it-works' | 'pricing' | 'feedback'

export interface NavItem {
  readonly key: NavKey
  readonly label: string
  readonly href: string
  readonly route: RouteName
}

/**
 * Nav and footer share these labels and this order (design.md §6, §7).
 *
 * The Feedback link is the only entry the S11 feature flag adds, and it is the
 * only one that stays out of the footer: the brief asked for a nav link, not a
 * second one on every page.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: 'home', label: 'Home', href: hrefFor('home'), route: 'home' },
  { key: 'product', label: 'Product', href: hrefFor('product'), route: 'product' },
  { key: 'how-it-works', label: 'How it works', href: hrefFor('how-it-works'), route: 'how-it-works' },
  { key: 'pricing', label: 'Pricing', href: hrefFor('pricing'), route: 'pricing' },
  ...(FEEDBACK_ENABLED
    ? [{ key: 'feedback' as const, label: 'Feedback', href: hrefFor('feedback'), route: 'feedback' as const }]
    : []),
]

export interface FooterLink {
  readonly label: string
  readonly href: string
}

export const FOOTER_LINKS: readonly FooterLink[] = [
  ...NAV_ITEMS.filter((item) => item.key !== 'home' && item.key !== 'feedback').map((item) => ({
    label: item.label,
    href: item.href,
  })),
  { label: 'Docs', href: hrefFor('docs') },
  { label: 'Sign in', href: hrefFor('signin') },
]
