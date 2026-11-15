/**
 * Feature-flag names for work that is not part of the shipped path yet.
 *
 * Every flag defaults to **off**, so landing a contract, port or mock changes no
 * existing behaviour. A session turns a feature on by passing an explicit
 * override where it reads the flag; there is no ambient/environment lookup in
 * this package.
 */
export const FEATURE_FLAGS = Object.freeze({
  feedback: 'feedback',
  waitlist: 'waitlist',
  approvalLinkRelay: 'approval-link-relay',
  runbookCatalog: 'runbook-catalog',
  connectors: 'connectors',
  memory: 'memory',
  browserDriver: 'browser-driver',
  computerDriver: 'computer-driver',
  transcription: 'transcription',
} as const)

export type FeatureFlagName = (typeof FEATURE_FLAGS)[keyof typeof FEATURE_FLAGS]

export const FEATURE_FLAG_NAMES = Object.freeze([
  FEATURE_FLAGS.feedback,
  FEATURE_FLAGS.waitlist,
  FEATURE_FLAGS.approvalLinkRelay,
  FEATURE_FLAGS.runbookCatalog,
  FEATURE_FLAGS.connectors,
  FEATURE_FLAGS.memory,
  FEATURE_FLAGS.browserDriver,
  FEATURE_FLAGS.computerDriver,
  FEATURE_FLAGS.transcription,
] as const) satisfies readonly FeatureFlagName[]

export const DEFAULT_FEATURE_FLAGS: Readonly<Record<FeatureFlagName, boolean>> = Object.freeze({
  [FEATURE_FLAGS.feedback]: false,
  [FEATURE_FLAGS.waitlist]: false,
  [FEATURE_FLAGS.approvalLinkRelay]: false,
  [FEATURE_FLAGS.runbookCatalog]: false,
  [FEATURE_FLAGS.connectors]: false,
  [FEATURE_FLAGS.memory]: false,
  [FEATURE_FLAGS.browserDriver]: false,
  [FEATURE_FLAGS.computerDriver]: false,
  [FEATURE_FLAGS.transcription]: false,
})

/** Explicit override wins; otherwise the flag is off. */
export function isFeatureEnabled(
  flag: FeatureFlagName,
  overrides: Partial<Record<FeatureFlagName, boolean>> = {},
): boolean {
  return overrides[flag] ?? DEFAULT_FEATURE_FLAGS[flag]
}
