import { FEATURE_FLAGS, isFeatureEnabled } from '@h1bot/contracts'

/**
 * Renderer feature flags.
 *
 * Every flag defaults to off, so a build without it behaves exactly like the
 * release before it. Voice input (D15) uses the contract's `transcription` flag;
 * the value is passed in rather than read from a global, so a test can turn it
 * on and the build-time env is the only source.
 */
export function transcriptionFlag(value: string | boolean | undefined): boolean {
  return isFeatureEnabled(FEATURE_FLAGS.transcription, { transcription: value === '1' || value === true })
}
