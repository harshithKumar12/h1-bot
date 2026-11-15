import { FEATURE_FLAGS, isFeatureEnabled, type FeatureFlagName } from '@h1bot/contracts'

export { DEFAULT_FEATURE_FLAGS, FEATURE_FLAGS, FEATURE_FLAG_NAMES, isFeatureEnabled } from '@h1bot/contracts'

/**
 * The loop is behind the `connectors` flag added in the C0 contract round. With
 * no override the flag is off, so registering a loop and calling `runOnce`
 * performs no fetch, no rule evaluation and no delivery — the shipped path is
 * unchanged until a build opts in.
 */
export const CONNECTOR_LOOP_FLAG: FeatureFlagName = FEATURE_FLAGS.connectors

export function connectorLoopEnabled(
  overrides: Partial<Record<FeatureFlagName, boolean>> = {},
): boolean {
  return isFeatureEnabled(CONNECTOR_LOOP_FLAG, overrides)
}
