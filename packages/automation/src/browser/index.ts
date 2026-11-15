/**
 * Browser automation (X4, FB7): isolated per-bot profile, CDP driver, policy
 * gate, take-over lease and live frames.
 */
export {
  BrowserError,
  isBrowserError,
  type BrowserErrorCode,
} from './errors.js'
export { BrowserProfileStore, defaultProfileRoot } from './profile.js'
export {
  CdpConnection,
  type CdpConnectOptions,
  type CdpEvent,
  type CdpEventListener,
  type CdpTransport,
} from './cdp.js'
export {
  ChromeLauncher,
  findBrowserExecutables,
  launchArgs,
  type BrowserLauncher,
  type ChromeExecutable,
  type LaunchBrowserOptions,
  type LaunchedBrowser,
} from './chrome.js'
export { MAX_SNAPSHOT_ELEMENTS, MAX_SNAPSHOT_TEXT, SNAPSHOT_SCRIPT, parseSnapshot } from './snapshot.js'
export {
  BrowserGate,
  classifyBrowserAction,
  hostAllowed,
  type BrowserActionContext,
  type BrowserActor,
  type BrowserClassification,
  type BrowserGateOptions,
  type BrowserPolicyRecord,
} from './gate.js'
export {
  BrowserTakeoverController,
  BrowserTakeoverError,
  type BrowserTakeoverHolder,
  type BrowserTakeoverListener,
  type BrowserTakeoverState,
} from './takeover.js'
export {
  BrowserLiveView,
  type BrowserFrame,
  type BrowserFrameListener,
  type BrowserLiveViewOptions,
} from './live.js'
export type {
  BrowserBackend,
  BrowserBackendOpenOptions,
  BrowserBackendSession,
  BrowserPage as BrowserBackendPage,
} from './backend.js'
export { CdpBrowserBackend, type CdpBrowserBackendOptions } from './cdp-backend.js'
export {
  BrowserAutomationEngine,
  type BrowserEngineOptions,
  type BrowserSessionView,
} from './engine.js'
