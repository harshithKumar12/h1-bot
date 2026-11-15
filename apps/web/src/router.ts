/**
 * Hash routing. The site is a static build, so every route is a fragment: no
 * server rewrites are needed and the build can be opened from any host (or from
 * the filesystem during review).
 */

export type RouteName =
  | 'home'
  | 'product'
  | 'how-it-works'
  | 'pricing'
  | 'download'
  | 'downloaded'
  | 'docs'
  | 'signin'
  | 'signup'
  | 'account'
  | 'billing'
  | 'change-plan'
  | 'device'
  | 'approval'
  | 'not-found'

export interface Route {
  readonly name: RouteName
  readonly path: string
  readonly title: string
  /** Extra segments, e.g. the pairing code on /device. */
  readonly params: Readonly<Record<string, string>>
}

interface RouteDefinition {
  readonly name: RouteName
  readonly path: string
  readonly title: string
}

/** Order matters: `/device/:code` is matched before `/device`. */
export const ROUTES: readonly RouteDefinition[] = [
  { name: 'home', path: '/', title: 'H1Bot — AI agents that keep working' },
  { name: 'product', path: '/product', title: 'Product — H1Bot' },
  { name: 'how-it-works', path: '/how-it-works', title: 'How it works — H1Bot' },
  { name: 'pricing', path: '/pricing', title: 'Pricing — H1Bot' },
  { name: 'download', path: '/download', title: 'Download — H1Bot' },
  { name: 'downloaded', path: '/downloaded', title: 'Next steps — H1Bot' },
  { name: 'docs', path: '/docs', title: 'Docs — H1Bot' },
  { name: 'signin', path: '/signin', title: 'Sign in — H1Bot' },
  { name: 'signup', path: '/signup', title: 'Start free trial — H1Bot' },
  { name: 'account', path: '/account', title: 'Account — H1Bot' },
  { name: 'billing', path: '/billing', title: 'Billing — H1Bot' },
  { name: 'change-plan', path: '/billing/change-plan', title: 'Change plan — H1Bot' },
  { name: 'device', path: '/device', title: 'Authorize this computer — H1Bot' },
]

const NOT_FOUND: Route = {
  name: 'not-found',
  path: '/',
  title: 'Page not found — H1Bot',
  params: {},
}

export function parseRoute(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const clean = raw.split('?')[0] ?? ''
  const withSlash = clean.startsWith('/') ? clean : `/${clean}`
  const trimmed = withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : '/'
  const segments = trimmed.split('/').filter(Boolean)

  if (segments.length === 2 && segments[0] === 'device' && segments[1]) {
    return {
      name: 'device',
      path: `/device/${segments[1]}`,
      title: 'Authorize this computer — H1Bot',
      params: { code: decodeURIComponent(segments[1]) },
    }
  }

  // The approval link keeps its token in the query part of the fragment
  // (`#/approval/<id>?token=…`); `parseRoute` drops the query, so the page reads
  // the token from `window.location.hash` itself.
  if (segments.length === 2 && segments[0] === 'approval' && segments[1]) {
    return {
      name: 'approval',
      path: `/approval/${segments[1]}`,
      title: 'Approval request — H1Bot',
      params: { linkId: decodeURIComponent(segments[1]) },
    }
  }

  const match = ROUTES.find((route) => route.path === trimmed)
  if (!match) return NOT_FOUND
  return { name: match.name, path: match.path, title: match.title, params: {} }
}

export function currentRoute(): Route {
  if (typeof window === 'undefined') return parseRoute('/')
  return parseRoute(window.location.hash)
}

export function hrefFor(name: RouteName): string {
  const match = ROUTES.find((route) => route.name === name)
  return `#${match?.path ?? '/'}`
}

/** Navigates without a full page load; the hashchange listener re-renders. */
export function navigate(path: string): void {
  if (typeof window === 'undefined') return
  const next = path.startsWith('#') ? path : `#${path}`
  if (window.location.hash === next) return
  window.location.hash = next
}
