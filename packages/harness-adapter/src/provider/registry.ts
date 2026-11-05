import { FatalError, SECRET_KEYS, type ModelRef } from '@h1bot/contracts'

/** Reasoning support advertised for a model; mirrors the vendored config shape. */
export interface ModelReasoningSpec {
  readonly efforts: readonly string[]
  /** Sent as `reasoning_effort` when the caller does not override it. */
  readonly defaultEffort?: string
}

export interface ModelSpec {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  /** `false`/absent means the model has no reasoning mode. */
  readonly reasoning?: ModelReasoningSpec
}

/**
 * One provider the harness can drive. Everything here is data, so adding a
 * provider is a registry entry rather than an adapter change (H6).
 */
export interface ProviderSpec {
  readonly id: string
  readonly label: string
  /** Vendored provider entrypoint loaded by the core (`@h1bot/ai/providers/...`). */
  readonly package: string
  readonly defaultBaseUrl: string
  readonly defaultModel: string
  readonly models: readonly ModelSpec[]
  /** `false` forces one tool call per model turn. */
  readonly parallelToolCalls?: boolean
}

export interface ResolvedProvider {
  readonly spec: ProviderSpec
  readonly model: ModelSpec
  readonly modelRef: ModelRef
  readonly baseUrl: string
  /** Secret name only. The value is read through SecretsPort. */
  readonly secretKey: string
}

/**
 * DeepSeek V4.1 Flash — the first supported path (H3). It speaks the
 * OpenAI-compatible chat protocol. Parallel tool calls are forced off: the
 * host then has to issue one call per turn, which is the sequential case the
 * integration test covers.
 */
export const DEEPSEEK_V41_FLASH: ModelSpec = Object.freeze({
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  contextLimit: 128_000,
  outputLimit: 8_192,
  reasoning: Object.freeze({ efforts: Object.freeze(['low', 'medium', 'high']), defaultEffort: 'medium' }),
})

export const DEEPSEEK_PROVIDER: ProviderSpec = Object.freeze({
  id: 'deepseek',
  label: 'DeepSeek',
  package: '@h1bot/ai/providers/deepseek',
  defaultBaseUrl: 'https://api.deepseek.com/v1',
  defaultModel: DEEPSEEK_V41_FLASH.id,
  models: Object.freeze([DEEPSEEK_V41_FLASH]),
  parallelToolCalls: false,
})

export const DEFAULT_PROVIDER_SPECS: readonly ProviderSpec[] = Object.freeze([DEEPSEEK_PROVIDER])

/** Make a generic OpenAI-compatible provider without touching adapter code. */
export function defineOpenAICompatibleProvider(input: {
  readonly id: string
  readonly label: string
  readonly baseUrl: string
  readonly defaultModel: string
  readonly models: readonly ModelSpec[]
  readonly parallelToolCalls?: boolean
}): ProviderSpec {
  return {
    id: input.id,
    label: input.label,
    package: '@h1bot/ai/providers/openai-compatible',
    defaultBaseUrl: input.baseUrl,
    defaultModel: input.defaultModel,
    models: input.models,
    ...(input.parallelToolCalls === undefined ? {} : { parallelToolCalls: input.parallelToolCalls }),
  }
}

/**
 * Provider switch point (H6). Unknown providers fail closed with a clear,
 * key-free error instead of silently falling back to another vendor.
 */
export class ProviderRegistry {
  private readonly specs = new Map<string, ProviderSpec>()

  constructor(specs: readonly ProviderSpec[] = DEFAULT_PROVIDER_SPECS) {
    for (const spec of specs) this.register(spec)
  }

  register(spec: ProviderSpec): this {
    if (!spec.id) throw new FatalError('Provider id is required', { code: 'invalid_provider' })
    if (!spec.package) throw new FatalError(`Provider ${spec.id} has no package`, { code: 'invalid_provider' })
    if (spec.models.length === 0) throw new FatalError(`Provider ${spec.id} has no models`, { code: 'invalid_provider' })
    this.specs.set(spec.id, spec)
    return this
  }

  has(id: string): boolean {
    return this.specs.has(id)
  }

  get(id: string): ProviderSpec | undefined {
    return this.specs.get(id)
  }

  list(): ProviderSpec[] {
    return [...this.specs.values()]
  }

  require(id: string): ProviderSpec {
    const spec = this.specs.get(id)
    if (!spec) {
      throw new FatalError(`Unknown model provider: ${id}`, {
        code: 'unsupported_provider',
        details: { provider: id, known: this.list().map((entry) => entry.id) },
      })
    }
    return spec
  }

  /** Resolve a ModelRef to a provider + model + effective endpoint. */
  resolve(ref: ModelRef, overrides?: { readonly baseUrl?: string }): ResolvedProvider {
    const spec = this.require(ref.provider)
    const modelID = ref.model && ref.model.length > 0 ? ref.model : spec.defaultModel
    const model = spec.models.find((entry) => entry.id === modelID)
    if (!model) {
      throw new FatalError(`Unknown model ${modelID} for provider ${spec.id}`, {
        code: 'unsupported_model',
        details: { provider: spec.id, model: modelID, known: spec.models.map((entry) => entry.id) },
      })
    }
    const baseUrl = overrides?.baseUrl ?? ref.baseUrl ?? spec.defaultBaseUrl
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new FatalError(`Provider ${spec.id} has an invalid base URL`, {
        code: 'invalid_base_url',
        details: { provider: spec.id },
      })
    }
    return {
      spec,
      model,
      modelRef: { provider: spec.id, model: model.id, baseUrl },
      baseUrl,
      secretKey: SECRET_KEYS.modelApiKey(spec.id),
    }
  }
}
