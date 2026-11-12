import { FatalError, type ModelRef, type SecretsPort } from '@h1bot/contracts'
import { safeMessage } from '../redact.js'
import type { ProviderRuntimeOverrides } from '../types.js'
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  defineOpenAICompatibleProvider,
  type ProviderSpec,
  type ResolvedProvider,
} from './registry.js'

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

/** Env-style values for one generic OpenAI-compatible provider. */
export interface EnvProviderInput {
  /** `MODEL_NAME`: either `<provider>/<model>` or a bare model id. */
  readonly model: string
  /** `BASE_URL`: the OpenAI-compatible endpoint. */
  readonly baseUrl: string
  readonly label?: string
  readonly contextLimit?: number
  readonly outputLimit?: number
  readonly parallelToolCalls?: boolean
}

export interface EnvProviderConfig {
  readonly provider: ProviderSpec
  readonly modelRef: ModelRef
}

const DEFAULT_CONTEXT_LIMIT = 128_000
const DEFAULT_OUTPUT_LIMIT = 8_192

/**
 * Map `.env` model/endpoint values onto the harness OpenAI-compatible provider
 * config (H6). The provider id is the part before `/` in `MODEL_NAME` when one
 * is given; a bare model id uses the generic `openai-compatible` id.
 *
 * Errors name the variable and never echo its value: the base URL may contain
 * credentials and the caller redacts before showing anything.
 */
export function openAICompatibleProviderFromEnv(input: EnvProviderInput): EnvProviderConfig {
  const rawModel = typeof input.model === 'string' ? input.model.trim() : ''
  if (rawModel === '') {
    throw new FatalError('MODEL_NAME is required for the OpenAI-compatible provider', {
      code: 'invalid_model',
    })
  }
  const slash = rawModel.indexOf('/')
  const providerId = slash > 0 ? rawModel.slice(0, slash).trim() : OPENAI_COMPATIBLE_PROVIDER_ID
  const modelId = slash > 0 ? rawModel.slice(slash + 1).trim() : rawModel
  if (providerId === '' || modelId === '') {
    throw new FatalError('MODEL_NAME must be "<provider>/<model>" or a bare model id', {
      code: 'invalid_model',
    })
  }

  const rawBaseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
  if (!/^https?:\/\//i.test(rawBaseUrl)) {
    throw new FatalError('BASE_URL must be an http(s) URL', { code: 'invalid_base_url' })
  }

  const provider = defineOpenAICompatibleProvider({
    id: providerId,
    label: input.label ?? 'OpenAI-compatible',
    baseUrl: rawBaseUrl,
    defaultModel: modelId,
    models: [
      {
        id: modelId,
        name: modelId,
        contextLimit: input.contextLimit ?? DEFAULT_CONTEXT_LIMIT,
        outputLimit: input.outputLimit ?? DEFAULT_OUTPUT_LIMIT,
      },
    ],
    parallelToolCalls: input.parallelToolCalls ?? false,
  })

  return {
    provider,
    // `parseModel` in the HTTP layer keeps provider/model; the provider spec
    // owns the base URL, so callers must register this spec with the adapter.
    modelRef: { provider: providerId, model: modelId, baseUrl: rawBaseUrl },
  }
}
