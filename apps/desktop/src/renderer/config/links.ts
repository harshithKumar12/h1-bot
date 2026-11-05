/**
 * Every placeholder URL the renderer opens in the system browser, in one
 * place so S7 (and S1/S9 when the marketing pages ship) can replace the host
 * once. The desktop never renders prices or takes payment itself; pricing and
 * download links only ever leave through `DesktopDeps.openExternal`.
 */

export interface LinkConfig {
  readonly website: string
  readonly pricing: string
  readonly download: string
  readonly account: string
  readonly computers: string
  /** Browser end of the desktop-to-web authorization hand-off (K3). */
  readonly pairing: string
}

const DEFAULT_LINKS: LinkConfig = {
  website: 'https://h1bot.app',
  pricing: 'https://h1bot.app/pricing',
  download: 'https://h1bot.app/download',
  account: 'https://h1bot.app/account',
  computers: 'https://h1bot.app/account/computers',
  pairing: 'https://h1bot.app/device',
}

let current: LinkConfig = DEFAULT_LINKS

/**
 * Replace the links once the local server has reported the configured website.
 * Kept as getters so modules that captured `LINKS` still see the new values.
 */
export function configureLinks(links: Partial<LinkConfig>): void {
  current = { ...current, ...links }
}

export function resetLinks(): void {
  current = DEFAULT_LINKS
}

export const LINKS: LinkConfig = {
  get website() {
    return current.website
  },
  get pricing() {
    return current.pricing
  },
  get download() {
    return current.download
  },
  get account() {
    return current.account
  },
  get computers() {
    return current.computers
  },
  get pairing() {
    return current.pairing
  },
}

export type LinkKey = keyof LinkConfig
