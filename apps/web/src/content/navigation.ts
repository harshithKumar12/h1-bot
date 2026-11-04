import { hrefFor, type RouteName } from '../router'

export type NavKey = 'home' | 'product' | 'how-it-works' | 'pricing'

export interface NavItem {
  readonly key: NavKey
  readonly label: string
  readonly href: string
  readonly route: RouteName
}

/** Nav and footer share these labels and this order (design.md §6, §7). */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: 'home', label: 'Home', href: hrefFor('home'), route: 'home' },
  { key: 'product', label: 'Product', href: hrefFor('product'), route: 'product' },
  { key: 'how-it-works', label: 'How it works', href: hrefFor('how-it-works'), route: 'how-it-works' },
  { key: 'pricing', label: 'Pricing', href: hrefFor('pricing'), route: 'pricing' },
]

export interface FooterLink {
  readonly label: string
  readonly href: string
}

export const FOOTER_LINKS: readonly FooterLink[] = [
  ...NAV_ITEMS.filter((item) => item.key !== 'home').map((item) => ({
    label: item.label,
    href: item.href,
  })),
  { label: 'Docs', href: hrefFor('docs') },
  { label: 'Sign in', href: hrefFor('signin') },
]
