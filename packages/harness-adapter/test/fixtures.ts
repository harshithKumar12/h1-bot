import { SECRET_KEYS, type ModelRef } from '@h1bot/contracts'
import type { VendorEvent } from '../src/types.js'
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ProviderSpec,
} from '../src/provider/registry.js'

/**
 * The provider a configured install produces: one generic OpenAI-compatible
 * endpoint with the user's own model name. Tests register it explicitly because
 * the adapter ships no provider at all (S10 run 2, F4).
 */
export const TEST_PROVIDER_ID = OPENAI_COMPATIBLE_PROVIDER_ID

export const TEST_MODEL_ID = 'test-model'

export const TEST_PROVIDER: ProviderSpec = defineOpenAICompatibleProvider({
  id: OPENAI_COMPATIBLE_PROVIDER_ID,
  label: 'OpenAI-compatible',
  baseUrl: 'http://127.0.0.1:20128/v1',
  defaultModel: TEST_MODEL_ID,
  models: [{ id: TEST_MODEL_ID, name: TEST_MODEL_ID, contextLimit: 128_000, outputLimit: 8_192 }],
  parallelToolCalls: false,
})

export const TEST_MODEL_REF: ModelRef = {
  provider: OPENAI_COMPATIBLE_PROVIDER_ID,
  model: TEST_MODEL_ID,
}

export const TEST_SECRET_KEY = SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID)

/** A registry holding just the test provider. */
export function testProviders(): ProviderRegistry {
  return new ProviderRegistry([TEST_PROVIDER])
}

/** A final assistant response, not just prompt admission or a success signal. */
export function completionEvents(messageId = 'msg_final', text = 'Done'): VendorEvent[] {
  return [
    { type: 'session.text.ended', data: { assistantMessageID: messageId, text } },
    { type: 'session.step.ended', data: { assistantMessageID: messageId, finish: 'stop' } },
    { type: 'session.execution.succeeded', data: {} },
  ]
}
