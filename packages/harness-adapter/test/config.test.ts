import { describe, expect, test } from 'bun:test'
import { FatalError, InMemorySecrets, SECRET_KEYS, isH1BotError } from '@h1bot/contracts'
import { buildHarnessConfig, configError, resolveApiKey } from '../src/provider/config.js'
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ModelSpec,
  type ResolvedProvider,
} from '../src/provider/registry.js'

const API_KEY = 'sk-provider-test-key-000000'

const provider = defineOpenAICompatibleProvider({
  id: OPENAI_COMPATIBLE_PROVIDER_ID,
  label: 'OpenAI-compatible',
  baseUrl: 'https://endpoint.example.test/v1',
  defaultModel: 'user-model',
  models: [{ id: 'user-model', name: 'user-model', contextLimit: 128_000, outputLimit: 8_192 }],
  parallelToolCalls: false,
})

function resolved(baseUrl?: string): ResolvedProvider {
  return new ProviderRegistry([provider]).resolve({
    provider: OPENAI_COMPATIBLE_PROVIDER_ID,
    model: 'user-model',
    ...(baseUrl === undefined ? {} : { baseUrl }),
  })
}

describe('secrets through SecretsPort (H2)', () => {
  test('resolveApiKey reads the canonical key name and trims it', async () => {
    const secrets = new InMemorySecrets()
    await secrets.set(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID), `  ${API_KEY}\n`)

    await expect(resolveApiKey(secrets, resolved())).resolves.toBe(API_KEY)
  })

  test('a missing key fails closed and names the provider, never a value', async () => {
    const secrets = new InMemorySecrets()
    try {
      await resolveApiKey(secrets, resolved())
      throw new Error('expected resolveApiKey to throw')
    } catch (error) {
      expect(isH1BotError(error)).toBe(true)
      const fatal = error as FatalError
      expect(fatal.kind).toBe('fatal')
      expect(fatal.code).toBe('missing_api_key')
      expect(fatal.message).toContain(OPENAI_COMPATIBLE_PROVIDER_ID)
      expect(fatal.message).not.toContain(API_KEY)
    }
  })

  test('a blank key is treated as missing', async () => {
    const secrets = new InMemorySecrets()
    await secrets.set(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID), '   \t ')
    await expect(resolveApiKey(secrets, resolved())).rejects.toThrow(/No API key stored/)
  })
})

describe('core config builder (H2/H3)', () => {
  test('builds the OpenAI-compatible provider entry for the saved model name', () => {
    const config = buildHarnessConfig({
      resolved: resolved('http://127.0.0.1:9000/v1'),
      apiKey: API_KEY,
    })

    expect(config.model).toBe(`${OPENAI_COMPATIBLE_PROVIDER_ID}/user-model`)
    const entry = config.providers[OPENAI_COMPATIBLE_PROVIDER_ID]
    expect(entry?.name).toBe('OpenAI-compatible')
    expect(entry?.package).toBe('@h1bot/ai/providers/openai-compatible')
    expect(entry?.settings).toEqual({
      apiKey: API_KEY,
      baseURL: 'http://127.0.0.1:9000/v1',
    })

    const model = entry?.models['user-model']
    expect(model?.name).toBe('user-model')
    expect(model?.limit).toEqual({ context: 128_000, output: 8_192 })
    // No reasoning is advertised for an arbitrary endpoint.
    expect(model?.capabilities).toEqual({
      tools: true,
      input: ['text'],
      output: ['text'],
    })
    // The provider forces one tool call per turn; nothing else is set.
    expect(model?.settings).toEqual({ parallelToolCalls: false })
  })

  test('a reasoning override is passed through when a provider sets one', () => {
    const config = buildHarnessConfig({
      resolved: resolved(),
      apiKey: API_KEY,
      overrides: { reasoningEffort: 'high' },
    })
    expect(config.providers[OPENAI_COMPATIBLE_PROVIDER_ID]?.models['user-model']?.settings).toEqual({
      reasoningEffort: 'high',
      parallelToolCalls: false,
    })
  })

  test('reasoning effort can be disabled with null', () => {
    const config = buildHarnessConfig({
      resolved: resolved(),
      apiKey: API_KEY,
      overrides: { reasoningEffort: null },
    })
    const settings = config.providers[OPENAI_COMPATIBLE_PROVIDER_ID]?.models['user-model']?.settings
    expect(settings).toEqual({ parallelToolCalls: false })
    expect(settings && 'reasoningEffort' in settings).toBe(false)
  })

  test('parallel tool calls can be re-enabled per run', () => {
    const config = buildHarnessConfig({
      resolved: resolved(),
      apiKey: API_KEY,
      overrides: { parallelToolCalls: true },
    })
    expect(config.providers[OPENAI_COMPATIBLE_PROVIDER_ID]?.models['user-model']?.settings).toEqual({
      parallelToolCalls: true,
    })
  })

  test('baseUrl override beats the resolved endpoint', () => {
    const config = buildHarnessConfig({
      resolved: resolved('https://endpoint.example.test/v1'),
      apiKey: API_KEY,
      overrides: { baseUrl: 'http://localhost:11434/v1' },
    })
    expect(config.providers[OPENAI_COMPATIBLE_PROVIDER_ID]?.settings.baseURL).toBe(
      'http://localhost:11434/v1',
    )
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
    const config = buildHarnessConfig({ resolved: resolved(), apiKey: API_KEY })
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
