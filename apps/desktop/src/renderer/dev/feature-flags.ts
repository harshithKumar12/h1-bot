/**
 * Desktop feature flags.
 *
 * Mirrors the frozen contract's flag names (`FEATURE_FLAGS` in
 * `packages/contracts`, contracts branch C0) until that branch lands; the id is
 * the same, so the swap is an import change, not a rename. Every flag defaults
 * to off, so mounting a flagged element changes no existing behaviour.
 */
export const DESKTOP_FEATURE_FLAGS = Object.freeze({
  runbookCatalog: 'runbook-catalog',
} as const)

export type DesktopFeatureFlag = (typeof DESKTOP_FEATURE_FLAGS)[keyof typeof DESKTOP_FEATURE_FLAGS]

const DEFAULT_FLAGS: Readonly<Record<DesktopFeatureFlag, boolean>> = Object.freeze({
  [DESKTOP_FEATURE_FLAGS.runbookCatalog]: false,
})

/** Explicit override wins; otherwise the flag is off. */
export function isFeatureEnabled(
  flag: DesktopFeatureFlag,
  overrides: Partial<Record<DesktopFeatureFlag, boolean>> = {},
): boolean {
  return overrides[flag] ?? DEFAULT_FLAGS[flag]
}

/**
 * Dev-only way in for the screenshot run (`VITE_RUNBOOK_CATALOG=1`). A release
 * build has no env value, so the flag stays off and the shipped path is
 * unchanged.
 */
export function flagOverridesFromEnv(
  env: { readonly VITE_RUNBOOK_CATALOG?: string; readonly [key: string]: unknown } = import.meta.env,
): Partial<Record<DesktopFeatureFlag, boolean>> {
  return env.VITE_RUNBOOK_CATALOG === '1'
    ? { [DESKTOP_FEATURE_FLAGS.runbookCatalog]: true }
    : {}
}
