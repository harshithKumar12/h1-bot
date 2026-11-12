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
 * The one provider id the desktop speaks: a generic OpenAI-compatible endpoint
 * the user points at their own key. The model name comes from settings, never
 * from a built-in list, so no vendor is baked into the app (H3/H6).
 */
export const OPENAI_COMPATIBLE_PROVIDER_ID = 'openai-compatible'

/**
 * No provider ships built in. A packaged registry with a vendor default would
 * route a fresh install at that vendor's endpoint and key name; instead the
 * caller (the runtime, from saved settings) registers one generic
 * OpenAI-compatible provider at boot and again whenever settings change.
 */
export const DEFAULT_PROVIDER_SPECS: readonly ProviderSpec[] = Object.freeze([])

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

export interface ProviderRegistryOptions {
  /**
   * Builds a provider for a `ModelRef` the registry does not hold. The runtime
   * uses this to turn the endpoint and model names saved in Settings into a
   * provider at run time, so a change takes effect without a restart.
   */
  readonly resolveMissing?: (ref: ModelRef) => ProviderSpec | null
}

/**
 * Provider switch point (H6). Unknown providers fail closed with a clear,
 * key-free error instead of silently falling back to another vendor.
 */
export class ProviderRegistry {
  private readonly specs = new Map<string, ProviderSpec>()
  private readonly resolveMissing: ProviderRegistryOptions['resolveMissing']

  constructor(specs: readonly ProviderSpec[] = DEFAULT_PROVIDER_SPECS, options: ProviderRegistryOptions = {}) {
    for (const spec of specs) this.register(spec)
    this.resolveMissing = options.resolveMissing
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
    const spec = this.specFor(ref)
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

  /**
   * A registered provider, or one built on demand from the saved settings. The
   * built provider is returned per call and never cached: the user may change
   * the endpoint or model name in Settings while the runtime is running.
   */
  private specFor(ref: ModelRef): ProviderSpec {
    const known = this.specs.get(ref.provider)
    if (known !== undefined) return known
    const built = this.resolveMissing?.(ref) ?? null
    if (built === null) return this.require(ref.provider)
    if (built.id !== ref.provider) {
      throw new FatalError(`Provider ${ref.provider} resolved to ${built.id}`, {
        code: 'invalid_provider',
        details: { provider: ref.provider },
      })
    }
    return built
  }
}
