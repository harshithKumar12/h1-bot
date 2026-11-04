import { FatalError, type SecretsPort } from '@h1bot/contracts'
import { safeMessage } from '../redact.js'
import type { ProviderRuntimeOverrides } from '../types.js'
import type { ResolvedProvider } from './registry.js'

export interface ProviderConfigEntry {
  readonly name: string
  readonly package: string
  readonly settings: Readonly<Record<string, unknown>>
  readonly models: Readonly<Record<string, ModelConfigEntry>>
}

export interface ModelConfigEntry {
  readonly name: string
  readonly capabilities: Readonly<Record<string, unknown>>
  readonly limit: { readonly context: number; readonly output: number }
  readonly settings?: Readonly<Record<string, unknown>>
}

/**
 * The JSON config the vendored core ingests for one run. It holds the API key
 * in memory; it is never written to disk, logged or included in an event.
 */
export interface HarnessCoreConfig {
  readonly model: string
  readonly providers: Readonly<Record<string, ProviderConfigEntry>>
  /** Part of the JSON config bag handed to the vendored core. */
  readonly [key: string]: unknown
}

export interface BuildConfigInput {
  readonly resolved: ResolvedProvider
  readonly apiKey: string
  readonly overrides?: ProviderRuntimeOverrides
}

/**
 * Read the user's key through SecretsPort only (H2). Fail closed with an error
 * that names the provider but never echoes any key material.
 */
export async function resolveApiKey(secrets: SecretsPort, resolved: ResolvedProvider): Promise<string> {
  const value = await secrets.get(resolved.secretKey)
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FatalError(`No API key stored for provider ${resolved.spec.id}`, {
      code: 'missing_api_key',
      details: { provider: resolved.spec.id, secret: resolved.secretKey },
    })
  }
  return value.trim()
}

/** Pure config builder: provider registry entry + key -> vendored core config. */
export function buildHarnessConfig(input: BuildConfigInput): HarnessCoreConfig {
  const { resolved, overrides } = input
  const spec = resolved.spec
  const model = resolved.model
  const effort =
    overrides?.reasoningEffort === null
      ? undefined
      : overrides?.reasoningEffort ?? model.reasoning?.defaultEffort
  const parallelToolCalls = overrides?.parallelToolCalls ?? spec.parallelToolCalls
  const baseUrl = overrides?.baseUrl ?? resolved.baseUrl

  const settings: Record<string, unknown> = {
    apiKey: input.apiKey,
    baseURL: baseUrl,
  }
  const modelSettings: Record<string, unknown> = {}
  if (effort !== undefined) modelSettings.reasoningEffort = effort
  if (parallelToolCalls !== undefined) modelSettings.parallelToolCalls = parallelToolCalls

  const capabilities: Record<string, unknown> = {
    tools: true,
    input: ['text'],
    output: ['text'],
    ...(model.reasoning
      ? {
          reasoning: {
            supported: true,
            effort: [...model.reasoning.efforts],
          },
        }
      : {}),
  }

  return {
    model: `${spec.id}/${model.id}`,
    providers: {
      [spec.id]: {
        name: spec.label,
        package: spec.package,
        settings,
        models: {
          [model.id]: {
            name: model.name,
            capabilities,
            limit: { context: model.contextLimit, output: model.outputLimit },
            ...(Object.keys(modelSettings).length === 0 ? {} : { settings: modelSettings }),
          },
        },
      },
    },
  }
}

/** Redacted, contract-safe wrapper for a config build failure. */
export function configError(error: unknown, secrets: readonly string[]): FatalError {
  return new FatalError(safeMessage(error, secrets), { code: 'config_build_failed' })
}
