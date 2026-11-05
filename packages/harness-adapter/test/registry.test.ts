import { describe, expect, test } from 'bun:test'
import { FatalError, SECRET_KEYS, isH1BotError, type ModelRef } from '@h1bot/contracts'
import {
  DEEPSEEK_PROVIDER,
  DEEPSEEK_V41_FLASH,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ProviderSpec,
} from '../src/provider/registry.js'

const deepseekRef: ModelRef = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }

describe('provider registry (H2/H3/H6)', () => {
  test('ships DeepSeek V4.1 Flash as the default provider path', () => {
    const registry = new ProviderRegistry()
    expect(registry.list().map((spec) => spec.id)).toEqual(['deepseek'])

    const spec = registry.require('deepseek')
    expect(spec).toBe(DEEPSEEK_PROVIDER)
    expect(spec.package).toBe('@h1bot/ai/providers/deepseek')
    expect(spec.defaultBaseUrl).toBe('https://api.deepseek.com/v1')
    expect(spec.defaultModel).toBe('deepseek-v4.1-flash')
    expect(spec.parallelToolCalls).toBe(false)
    expect(spec.models[0]).toBe(DEEPSEEK_V41_FLASH)
    expect(DEEPSEEK_V41_FLASH.reasoning?.efforts).toEqual(['low', 'medium', 'high'])
  })

  test('resolves a ModelRef to provider, model and canonical secret name', () => {
    const registry = new ProviderRegistry()
    const resolved = registry.resolve(deepseekRef)
    expect(resolved.spec.id).toBe('deepseek')
    expect(resolved.model.id).toBe('deepseek-v4.1-flash')
    expect(resolved.secretKey).toBe(SECRET_KEYS.modelApiKey('deepseek'))
    expect(resolved.secretKey).toBe('model.deepseek.apiKey')
    expect(resolved.baseUrl).toBe('https://api.deepseek.com/v1')
  })

  test('a model base URL overrides the registry default', () => {
    const registry = new ProviderRegistry()
    const resolved = registry.resolve({ ...deepseekRef, baseUrl: 'http://127.0.0.1:8080/v1' })
    expect(resolved.baseUrl).toBe('http://127.0.0.1:8080/v1')
    expect(resolved.modelRef.baseUrl).toBe('http://127.0.0.1:8080/v1')
  })

  test('an empty model id falls back to the provider default', () => {
    const registry = new ProviderRegistry()
    const resolved = registry.resolve({ provider: 'deepseek', model: '' })
    expect(resolved.model.id).toBe('deepseek-v4.1-flash')
  })

  test('unknown providers fail closed with a key-free error', () => {
    const registry = new ProviderRegistry()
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
    const registry = new ProviderRegistry()
    expect(() => registry.resolve({ provider: 'deepseek', model: 'gpt-9' })).toThrow(
      /Unknown model gpt-9 for provider deepseek/,
    )
  })

  test('rejects a non-http base URL', () => {
    const registry = new ProviderRegistry()
    expect(() => registry.resolve({ provider: 'deepseek', model: 'deepseek-v4.1-flash', baseUrl: 'file:///etc/passwd' })).toThrow(
      /invalid base URL/,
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
    const base: ProviderSpec = {
      id: 'bad',
      label: 'Bad',
      package: '@h1bot/ai/providers/deepseek',
      defaultBaseUrl: 'https://example.com',
      defaultModel: 'm',
      models: [],
    }
    expect(() => registry.register({ ...base, models: [] })).toThrow(/no models/)
    expect(() => registry.register({ ...base, id: '', models: base.models })).toThrow(/id is required/)
  })
})
