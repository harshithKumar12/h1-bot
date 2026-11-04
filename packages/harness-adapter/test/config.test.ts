import { describe, expect, test } from 'bun:test'
import { FatalError, InMemorySecrets, SECRET_KEYS, isH1BotError } from '@h1bot/contracts'
import { buildHarnessConfig, configError, resolveApiKey } from '../src/provider/config.js'
import {
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ModelSpec,
  type ResolvedProvider,
} from '../src/provider/registry.js'

const API_KEY = 'sk-deepseek-test-key-000000'

function deepseekResolved(baseUrl?: string): ResolvedProvider {
  return new ProviderRegistry().resolve(
    { provider: 'deepseek', model: 'deepseek-v4.1-flash', ...(baseUrl === undefined ? {} : { baseUrl }) },
  )
}

describe('secrets through SecretsPort (H2)', () => {
  test('resolveApiKey reads the canonical key name and trims it', async () => {
    const secrets = new InMemorySecrets()
    await secrets.set(SECRET_KEYS.modelApiKey('deepseek'), `  ${API_KEY}\n`)

    await expect(resolveApiKey(secrets, deepseekResolved())).resolves.toBe(API_KEY)
  })

  test('a missing key fails closed and names the provider, never a value', async () => {
    const secrets = new InMemorySecrets()
    try {
      await resolveApiKey(secrets, deepseekResolved())
      throw new Error('expected resolveApiKey to throw')
    } catch (error) {
      expect(isH1BotError(error)).toBe(true)
      const fatal = error as FatalError
      expect(fatal.kind).toBe('fatal')
      expect(fatal.code).toBe('missing_api_key')
      expect(fatal.message).toContain('deepseek')
      expect(fatal.message).not.toContain(API_KEY)
    }
  })

  test('a blank key is treated as missing', async () => {
    const secrets = new InMemorySecrets()
    await secrets.set(SECRET_KEYS.modelApiKey('deepseek'), '   \t ')
    await expect(resolveApiKey(secrets, deepseekResolved())).rejects.toThrow(/No API key stored/)
  })
})

describe('core config builder (H2/H3)', () => {
  test('builds the DeepSeek V4.1 Flash provider entry with reasoning and sequential tools', () => {
    const config = buildHarnessConfig({ resolved: deepseekResolved('http://127.0.0.1:9000/v1'), apiKey: API_KEY })

    expect(config.model).toBe('deepseek/deepseek-v4.1-flash')
    const provider = config.providers.deepseek
    expect(provider?.name).toBe('DeepSeek')
    expect(provider?.package).toBe('@h1bot/ai/providers/deepseek')
    expect(provider?.settings).toEqual({
      apiKey: API_KEY,
      baseURL: 'http://127.0.0.1:9000/v1',
    })

    const model = provider?.models['deepseek-v4.1-flash']
    expect(model?.name).toBe('DeepSeek V4.1 Flash')
    expect(model?.limit).toEqual({ context: 128_000, output: 8_192 })
    expect(model?.capabilities).toEqual({
      tools: true,
      input: ['text'],
      output: ['text'],
      reasoning: { supported: true, effort: ['low', 'medium', 'high'] },
    })
    // The registry's default reasoning effort and host-forced sequential tools.
    expect(model?.settings).toEqual({ reasoningEffort: 'medium', parallelToolCalls: false })
  })

  test('reasoning effort can be raised per run', () => {
    const config = buildHarnessConfig({
      resolved: deepseekResolved(),
      apiKey: API_KEY,
      overrides: { reasoningEffort: 'high' },
    })
    expect(config.providers.deepseek?.models['deepseek-v4.1-flash']?.settings).toEqual({
      reasoningEffort: 'high',
      parallelToolCalls: false,
    })
  })

  test('reasoning effort can be disabled with null', () => {
    const config = buildHarnessConfig({
      resolved: deepseekResolved(),
      apiKey: API_KEY,
      overrides: { reasoningEffort: null },
    })
    const settings = config.providers.deepseek?.models['deepseek-v4.1-flash']?.settings
    expect(settings).toEqual({ parallelToolCalls: false })
    expect(settings && 'reasoningEffort' in settings).toBe(false)
  })

  test('parallel tool calls can be re-enabled per run', () => {
    const config = buildHarnessConfig({
      resolved: deepseekResolved(),
      apiKey: API_KEY,
      overrides: { parallelToolCalls: true },
    })
    expect(config.providers.deepseek?.models['deepseek-v4.1-flash']?.settings).toEqual({
      reasoningEffort: 'medium',
      parallelToolCalls: true,
    })
  })

  test('baseUrl override beats the resolved endpoint', () => {
    const config = buildHarnessConfig({
      resolved: deepseekResolved('https://api.deepseek.com/v1'),
      apiKey: API_KEY,
      overrides: { baseUrl: 'http://localhost:11434/v1' },
    })
    expect(config.providers.deepseek?.settings.baseURL).toBe('http://localhost:11434/v1')
  })

  test('a model without reasoning gets no reasoning capability or effort', () => {
    const plainModel: ModelSpec = {
      id: 'plain',
      name: 'Plain',
      contextLimit: 4096,
      outputLimit: 1024,
    }
    const registry = new ProviderRegistry([
      defineOpenAICompatibleProvider({
        id: 'local',
        label: 'Local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        defaultModel: 'plain',
        models: [plainModel],
        parallelToolCalls: true,
      }),
    ])
    const config = buildHarnessConfig({ resolved: registry.resolve({ provider: 'local', model: 'plain' }), apiKey: API_KEY })

    expect(config.providers.local?.models.plain?.capabilities).toEqual({
      tools: true,
      input: ['text'],
      output: ['text'],
    })
    expect(config.providers.local?.models.plain?.settings).toEqual({ parallelToolCalls: true })
  })

  test('the config is JSON serialisable (the core ingests it as JSON)', () => {
    const config = buildHarnessConfig({ resolved: deepseekResolved(), apiKey: API_KEY })
    expect(() => JSON.stringify(config)).not.toThrow()
    expect(JSON.parse(JSON.stringify(config))).toEqual(config)
  })

  test('config errors are redacted', () => {
    const error = configError(new Error(`boom ${API_KEY}`), [API_KEY])
    expect(error.kind).toBe('fatal')
    expect(error.code).toBe('config_build_failed')
    expect(error.message).not.toContain(API_KEY)
  })
})
