import type { ElectronAPI } from "../api-types"

const deepLinkEvent = "h1bot:deep-link"

export function startDeepLinks(api: ElectronAPI) {
  void api.consumeInitialDeepLinks().then(emitDeepLinks)
  api.onDeepLink(emitDeepLinks)
}

function emitDeepLinks(urls: string[]) {
  if (urls.length === 0) return
  window.__H1BOT__ ??= {}
  window.__H1BOT__.deepLinks = [...(window.__H1BOT__.deepLinks ?? []), ...urls]
  window.dispatchEvent(new CustomEvent(deepLinkEvent, { detail: { urls } }))
}
