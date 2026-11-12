import { describe, expect, test } from 'bun:test'
import { FatalError, SECRET_KEYS, isH1BotError, type ModelRef } from '@h1bot/contracts'
import {
  DEFAULT_PROVIDER_SPECS,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ProviderSpec,
} from '../src/provider/registry.js'

const userSpec = defineOpenAICompatibleProvider({
  id: OPENAI_COMPATIBLE_PROVIDER_ID,
  label: 'OpenAI-compatible',
  baseUrl: 'http://127.0.0.1:20128/v1',
  defaultModel: 'user-model',
  models: [{ id: 'user-model', name: 'user-model', contextLimit: 128_000, outputLimit: 8_192 }],
  parallelToolCalls: false,
})

const userRef: ModelRef = { provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: 'user-model' }

/** A registry in the state a configured install produces: one built provider. */
function configured(): ProviderRegistry {
  return new ProviderRegistry([userSpec])
}

describe('provider registry (H2/H3/H6)', () => {
  test('ships no provider at all', () => {
    const registry = new ProviderRegistry()
    expect(DEFAULT_PROVIDER_SPECS).toEqual([])
    expect(registry.list()).toEqual([])
    // Nothing is baked in, so an unconfigured app cannot reach a vendor.
    expect(() => registry.resolve(userRef)).toThrow(/Unknown model provider/)
  })

  test('resolves a ModelRef to provider, model and canonical secret name', () => {
    const registry = configured()
    const resolved = registry.resolve(userRef)
    expect(resolved.spec.id).toBe(OPENAI_COMPATIBLE_PROVIDER_ID)
    expect(resolved.model.id).toBe('user-model')
    expect(resolved.secretKey).toBe(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID))
    expect(resolved.secretKey).toBe('model.openai-compatible.apiKey')
    expect(resolved.baseUrl).toBe('http://127.0.0.1:20128/v1')
  })

  test('a model base URL overrides the provider default', () => {
    const registry = configured()
    const resolved = registry.resolve({ ...userRef, baseUrl: 'http://127.0.0.1:8080/v1' })
    expect(resolved.baseUrl).toBe('http://127.0.0.1:8080/v1')
    expect(resolved.modelRef.baseUrl).toBe('http://127.0.0.1:8080/v1')
  })

  test('an empty model id falls back to the provider default', () => {
    const registry = configured()
    const resolved = registry.resolve({ provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: '' })
    expect(resolved.model.id).toBe('user-model')
  })

  test('unknown providers fail closed with a key-free error', () => {
    const registry = configured()
    try {
      registry.resolve({ provider: 'mystery', model: 'x' })
      throw new Error('expected resolve to throw')
    } catch (error) {
      expect(isH1BotError(error)).toBe(true)
      expect((error as FatalError).kind).toBe('fatal')
      expect((error as FatalError).code).toBe('unsupported_provider')
      expect((error as Error).message).not.toContain('apiKey')
    }
  })

  test('unknown models fail closed instead of guessing', () => {
    const registry = configured()
    expect(() => registry.resolve({ provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: 'gpt-9' })).toThrow(
      /Unknown model gpt-9 for provider openai-compatible/,
    )
  })

  test('rejects a non-http base URL', () => {
    const registry = configured()
    expect(() =>
      registry.resolve({
        provider: OPENAI_COMPATIBLE_PROVIDER_ID,
        model: 'user-model',
        baseUrl: 'file:///etc/passwd',
      }),
    ).toThrow(/invalid base URL/)
  })

  /**
   * F4: the runtime has no built-in provider. It passes a resolver that builds
   * one from the settings the user saved, so a model typed into Settings works
   * without the registry shipping anything.
   */
  test('builds a provider on demand from a resolver instead of a shipped list', () => {
    const registry = new ProviderRegistry([], { resolveMissing: (ref) => (ref.provider === userSpec.id ? userSpec : null) })
    expect(registry.list()).toEqual([])
    const resolved = registry.resolve(userRef)
    expect(resolved.spec.id).toBe(OPENAI_COMPATIBLE_PROVIDER_ID)
    expect(resolved.baseUrl).toBe('http://127.0.0.1:20128/v1')
    // Deliberately not cached: a settings change must take effect immediately.
    expect(registry.has(OPENAI_COMPATIBLE_PROVIDER_ID)).toBe(false)
  })

  test('the resolver cannot answer for a different provider id', () => {
    const registry = new ProviderRegistry([], { resolveMissing: () => userSpec })
    expect(() => registry.resolve({ provider: 'other-provider', model: 'x' })).toThrow(
      /resolved to openai-compatible/,
    )
  })

  test('more providers can be registered later without adapter changes (H6)', () => {
    const registry = new ProviderRegistry()
    const custom = defineOpenAICompatibleProvider({
      id: 'local-gateway',
      label: 'Local Gateway',
      baseUrl: 'http://127.0.0.1:11434/v1',
      defaultModel: 'local-model',
      models: [{ id: 'local-model', name: 'Local Model', contextLimit: 8192, outputLimit: 2048 }],
      parallelToolCalls: true,
    })
    registry.register(custom)

    expect(registry.has('local-gateway')).toBe(true)
    const resolved = registry.resolve({ provider: 'local-gateway', model: 'local-model' })
    expect(resolved.spec.package).toBe('@h1bot/ai/providers/openai-compatible')
    expect(resolved.baseUrl).toBe('http://127.0.0.1:11434/v1')
    expect(resolved.secretKey).toBe('model.local-gateway.apiKey')
  })

  test('refuses malformed provider specs', () => {
    const registry = new ProviderRegistry()
    const base: ProviderSpec = userSpec
    expect(() => registry.register({ ...base, models: [] })).toThrow(/no models/)
    expect(() => registry.register({ ...base, id: '', models: base.models })).toThrow(/id is required/)
  })
})
