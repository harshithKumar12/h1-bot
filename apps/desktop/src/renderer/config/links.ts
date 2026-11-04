/**
 * Every placeholder URL the renderer opens in the system browser, in one
 * place so S7 (and S1/S9 when the marketing pages ship) can replace the host
 * once. The desktop never renders prices or takes payment itself; pricing and
 * download links only ever leave through `DesktopDeps.openExternal`.
 */
export const LINKS = {
  website: 'https://h1bot.app',
  pricing: 'https://h1bot.app/pricing',
  download: 'https://h1bot.app/download',
  account: 'https://h1bot.app/account',
  computers: 'https://h1bot.app/account/computers',
  /** Browser end of the desktop-to-web authorization hand-off (K3). */
  pairing: 'https://h1bot.app/pair',
} as const

export type LinkKey = keyof typeof LINKS
