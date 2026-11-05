/**
 * Renderer-safe bridge to the loopback runtime server. Nothing in this barrel
 * imports `node:*`, so it can be bundled into the Electron renderer.
 */
export { LocalApiClient, LocalApiError, parseSseJson, type FetchLike, type LocalApiTarget } from './http.js'
export { SseParser, type SseMessage } from './sse.js'
export { HttpRuntimePort } from './runtime-port.js'
export { HttpSecretsPort } from './secrets-port.js'
export { HttpPairingClient } from './pairing.js'
export { HttpEntitlementPort, type PlanSnapshotView } from './entitlement.js'
export { eventsToThread, eventToThreadItem, summariseToolCall, type TaskHints } from './threads.js'
export {
  HttpDesktopBackend,
  createLiveDesktop,
  readInjectedServer,
  type LiveDesktop,
  type LiveDesktopOptions,
} from './live.js'
